/* Media library: staged uploads, reference index, safe deletion, serving.

   Uploads in three steps, designed for the Workers Free CPU limit (10 ms):
     1. POST /api/media/uploads            (session + CSRF)
        The browser declares the file, its resized versions, their sizes and
        SHA-256 checksums (computed in the browser). Limits and the storage
        quota are checked; a short-lived upload token is returned.
     2. PUT  /api/media/uploads/<id>/<part> (upload token, may be cross-origin)
        Each part goes straight to the Worker, not through Netlify's proxy
        (26 s timeout). The original is streamed into R2 without buffering;
        only its first 256 KB are read to confirm the real file type and
        dimensions. R2 verifies the declared SHA-256 itself, so integrity is
        checked without the Worker hashing megabytes.
     3. POST /api/media/uploads/<id>/commit (session + CSRF)
        Every part must exist in R2 with the declared size and checksum.
   R2 layout: public/<id>-w<width>.<ext> (served at /media/…),
              public/<id>.mp4 (videos), private/<id>.<ext> (original, never served).

   "Is this file still used?" is answered from media_refs, an index updated
   whenever a draft, a saved version or a publication is written — one
   indexed lookup instead of reading the whole history. */

import {HttpError, json, readJson, now, audit} from './http.mjs';
import {requireSession} from './auth.mjs';
import {sniff} from '../../shared/image-meta.mjs';
import {collectMedia} from '../../shared/validate.mjs';
import {isAllowedOrigin, mediaQuotaBytes, uploadSecret} from './config.mjs';

export const LIMITS = {
  originalBytes: 30 * 1024 * 1024,
  variantBytes: 6 * 1024 * 1024,
  videoBytes: 80 * 1024 * 1024,
  maxVariants: 8,
  maxPixels: 12000,
  minWidth: 200,
  sniffBytes: 256 * 1024,
};
const UPLOAD_TTL = 30 * 60 * 1000;
const HEX64 = /^[a-f0-9]{64}$/;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const VARIANT_TYPES = {'image/webp': 'webp', 'image/jpeg': 'jpg'};
const EXT = {'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4'};

/* ------------------------------------------------------------ reference index */

export function assetIdsIn(data) {
  const ids = new Set();
  for (const ref of collectMedia(data)) {
    const id = ref.startsWith('asset:') ? ref.slice(6) : /\/media\/([a-f0-9]{32})/.exec(ref)?.[1];
    if (id && /^[a-f0-9]{32}$/.test(id)) ids.add(id);
  }
  return ids;
}

/* Statements that replace the index entries of one reference. */
export function refStatements(env, ref, data) {
  return refStatementsForIds(env, ref, assetIdsIn(data));
}

/* The same, from asset ids already collected (publish reuses each page's). */
export function refStatementsForIds(env, ref, ids) {
  return [
    env.DB.prepare('DELETE FROM media_refs WHERE ref = ?').bind(ref),
    ...[...ids].map(id => env.DB.prepare('INSERT OR IGNORE INTO media_refs (asset_id, ref) VALUES (?, ?)').bind(id, ref)),
  ];
}

export const revisionRef = (doc, rev) => `revision:${doc}:${rev}`;

/* Drop index entries of saved versions that were pruned. */
export function pruneRefStatement(env, doc) {
  return env.DB.prepare(`DELETE FROM media_refs WHERE ref LIKE ? AND ref NOT IN
    (SELECT 'revision:' || doc_id || ':' || rev FROM revisions WHERE doc_id = ?)`).bind(`revision:${doc}:%`, doc);
}

async function usageMap(env, ids) {
  const map = new Map();
  if (!ids.length) return map;
  const {results} = await env.DB.prepare(`SELECT asset_id, ref FROM media_refs WHERE asset_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
  for (const r of results) {
    if (!map.has(r.asset_id)) map.set(r.asset_id, []);
    map.get(r.asset_id).push(r.ref);
  }
  return map;
}

function describe(refs) {
  const out = new Set();
  for (const r of refs) {
    const [kind, a] = r.split(':');
    out.add(kind === 'draft' ? `draft:${a}` : kind === 'release' ? 'publication' : 'history');
  }
  return [...out];
}

/* ------------------------------------------------------------------ listing */

function assetRow(r) {
  return {
    id: r.id, kind: r.kind, mime: r.mime, filename: r.filename, alt: r.alt,
    width: r.width, height: r.height, bytes: r.bytes,
    variants: JSON.parse(r.variants).map(({key, ...v}) => v), createdAt: r.created_at,
  };
}

export async function listMedia(request, env) {
  await requireSession(request, env);
  const {results} = await env.DB.prepare('SELECT * FROM assets ORDER BY created_at DESC LIMIT 500').all();
  const usage = await usageMap(env, results.map(r => r.id));
  // Counted exactly as the quota check in beginUpload counts it: originals
  // plus their resized versions, so "space left" never disagrees with it.
  const total = await env.DB.prepare('SELECT COALESCE(SUM(bytes), 0) AS n FROM assets').first();
  const variantBytes = await env.DB.prepare("SELECT COALESCE(SUM(json_extract(value, '$.bytes')), 0) AS n FROM assets, json_each(assets.variants)").first();
  return json({
    assets: results.map(r => ({...assetRow(r), usedIn: describe(usage.get(r.id) || [])})),
    storage: {used: total.n + variantBytes.n, quota: mediaQuotaBytes(env)},
  });
}

/* ------------------------------------------------------------ upload tokens */

const enc = new TextEncoder();
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function hmac(env, text) {
  const secret = uploadSecret(env);
  if (!secret) throw new HttpError(503, 'Uploads are not configured yet (UPLOAD_SECRET is missing).');
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}

/* A scope other than uploads ("gen": running an AI draft) is part of the
   signed text, so a token for one can never be used for the other. */
const signed = (scope, id, userId, exp) => `${scope ? `${scope}:` : ''}${id}.${userId}.${exp}`;

export async function makeScopedToken(env, scope, id, userId, exp) {
  return `${id}.${userId}.${exp}.${await hmac(env, signed(scope, id, userId, exp))}`;
}

export async function checkScopedToken(env, request, scope, id) {
  const what = scope ? 'link' : 'upload link';
  const invalid = scope ? 'Invalid link.' : 'Invalid upload.';
  const auth = request.headers.get('Authorization') || '';
  const m = /^Bearer ([a-f0-9]{32})\.(\d+)\.(\d+)\.([A-Za-z0-9_-]+)$/.exec(auth);
  if (!m || m[1] !== id || Number(m[3]) < Date.now()) throw new HttpError(401, `The ${what} expired. Please try again.`);
  const expected = await hmac(env, signed(scope, m[1], m[2], m[3]));
  if (expected.length !== m[4].length) throw new HttpError(401, invalid);
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ m[4].charCodeAt(i);
  if (diff) throw new HttpError(401, invalid);
  return Number(m[2]);
}

const makeToken = (env, id, userId, exp) => makeScopedToken(env, '', id, userId, exp);
const checkToken = (env, request, id) => checkScopedToken(env, request, '', id);

/* CORS only for the requests sent straight to the Worker (upload PUTs, AI
   draft runs), only for the editor's own origins. */
export function uploadCors(env, request, methods = 'PUT, OPTIONS') {
  const origin = request.headers.get('Origin');
  if (!origin || !isAllowedOrigin(env, request, origin) || origin === new URL(request.url).origin) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

/* ------------------------------------------------------------ upload: begin */

function cleanName(s) {
  return String(s || 'file').replace(/[^\w.\- ]+/g, '').slice(0, 120) || 'file';
}

async function cleanupExpired(env) {
  const {results} = await env.DB.prepare('SELECT asset_id, manifest FROM uploads WHERE expires_at < ?').bind(Date.now()).all();
  for (const r of results) {
    const m = JSON.parse(r.manifest);
    await env.MEDIA.delete(m.parts.map(p => p.key));
    await env.DB.prepare('DELETE FROM uploads WHERE asset_id = ?').bind(r.asset_id).run();
  }
}

export async function beginUpload(request, env) {
  const session = await requireSession(request, env);
  const body = await readJson(request, 8192);
  const kind = body.kind === 'video' ? 'video' : 'image';
  const o = body.original || {};
  if (!HEX64.test(o.sha256 || '') || !Number.isInteger(o.size) || o.size < 100) throw new HttpError(400, 'The file details are incomplete. Please try again.');
  const id = o.sha256.slice(0, 32);

  const existing = await env.DB.prepare('SELECT * FROM assets WHERE id = ?').bind(id).first();
  if (existing) return json({duplicate: true, asset: assetRow(existing)});

  const parts = [];
  let declared = o.size;
  if (kind === 'video') {
    if (o.type !== 'video/mp4') throw new HttpError(415, 'Please choose an MP4 video.');
    if (o.size > LIMITS.videoBytes) throw new HttpError(413, `Videos can be up to ${LIMITS.videoBytes / 1048576} MB. Please export a shorter or smaller MP4.`);
    parts.push({name: 'original', key: `public/${id}.mp4`, size: o.size, sha256: o.sha256, type: 'video/mp4'});
  } else {
    if (!IMAGE_TYPES.includes(o.type)) throw new HttpError(415, 'Please use a JPG, PNG or WebP photo.');
    if (o.size > LIMITS.originalBytes) throw new HttpError(413, `Photos can be up to ${LIMITS.originalBytes / 1048576} MB.`);
    parts.push({name: 'original', key: `private/${id}.${EXT[o.type]}`, size: o.size, sha256: o.sha256, type: o.type});
    const vs = Array.isArray(body.variants) ? body.variants : [];
    if (!vs.length || vs.length > LIMITS.maxVariants) throw new HttpError(400, 'The resized versions of the photo are missing. Please try again.');
    const widths = new Set();
    for (const v of vs) {
      if (!VARIANT_TYPES[v.type] || !HEX64.test(v.sha256 || '') || !Number.isInteger(v.size) || v.size < 100 || v.size > LIMITS.variantBytes
        || !Number.isInteger(v.width) || !Number.isInteger(v.height) || v.width < 100 || v.width > 4000 || v.height < 50 || v.height > LIMITS.maxPixels || widths.has(v.width)) {
        throw new HttpError(400, 'A resized version of the photo is not valid.');
      }
      widths.add(v.width);
      declared += v.size;
      parts.push({name: `w${v.width}`, key: `public/${id}-w${v.width}.${VARIANT_TYPES[v.type]}`, size: v.size, sha256: v.sha256, type: v.type, width: v.width, height: v.height});
    }
  }

  // Hard cap below R2's free storage, so the CMS can never run up a bill.
  const used = await env.DB.prepare('SELECT COALESCE(SUM(bytes), 0) AS n FROM assets').first();
  const variantBytes = await env.DB.prepare("SELECT COALESCE(SUM(json_extract(value, '$.bytes')), 0) AS n FROM assets, json_each(assets.variants)").first();
  if (used.n + variantBytes.n + declared > mediaQuotaBytes(env)) {
    throw new HttpError(507, 'The media library is full. Delete files you no longer use, or ask your administrator to raise the limit.');
  }

  await cleanupExpired(env);
  const exp = Date.now() + UPLOAD_TTL;
  const manifest = {kind, filename: cleanName(body.filename), alt: typeof body.alt === 'string' ? body.alt.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300) : '', parts, received: {}};
  await env.DB.prepare('INSERT OR REPLACE INTO uploads (asset_id, user_id, manifest, expires_at) VALUES (?, ?, ?, ?)')
    .bind(id, session.user.id, JSON.stringify(manifest), exp).run();
  return json({
    id,
    token: await makeToken(env, id, session.user.id, exp),
    uploadBase: new URL(request.url).origin,
    parts: parts.map(p => p.name),
  });
}

/* ------------------------------------------------------------- upload: parts */

function concat(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export async function putPart(request, env, id, partName) {
  const userId = await checkToken(env, request, id);
  const row = await env.DB.prepare('SELECT user_id, manifest, expires_at FROM uploads WHERE asset_id = ?').bind(id).first();
  if (!row || row.user_id !== userId || row.expires_at < Date.now()) throw new HttpError(410, 'The upload expired. Please try again.');
  const manifest = JSON.parse(row.manifest);
  const part = manifest.parts.find(p => p.name === partName);
  if (!part) throw new HttpError(404, 'Unknown upload part.');
  const length = Number(request.headers.get('Content-Length'));
  if (!request.body || length !== part.size) throw new HttpError(400, 'The file size does not match what was declared.');
  const httpMetadata = {contentType: part.type, cacheControl: part.key.startsWith('public/') ? 'public, max-age=31536000, immutable' : 'private, no-store'};

  if (part.name === 'original') {
    // Read only the beginning: enough to know what the file really is.
    const reader = request.body.getReader();
    let head = new Uint8Array(0);
    while (head.length < Math.min(LIMITS.sniffBytes, part.size)) {
      const {done, value} = await reader.read();
      if (done) break;
      head = concat(head, value);
    }
    const kind = sniff(head);
    if (!kind || kind.type !== part.type) throw new HttpError(415, 'This file is not what its name says. Please use a JPG, PNG or WebP photo, or an MP4 video.');
    if (kind.kind === 'image') {
      if (kind.width && (kind.width > LIMITS.maxPixels || kind.height > LIMITS.maxPixels)) throw new HttpError(413, 'This image is larger than 12000 pixels. Please make it smaller.');
      if (kind.width && Math.max(kind.width, kind.height) < LIMITS.minWidth) throw new HttpError(400, 'This image is too small. Please use a larger version.');
      manifest.originalSize = kind.width ? {width: kind.width, height: kind.height} : null;
    }
    // Hand the rest of the request to R2 as a stream of the declared length.
    // The bytes already read go in first; then the locks are released and the
    // remainder is piped. Between two of the runtime's own streams pipeTo runs
    // in native code, so a 20 MB photo costs no JavaScript CPU time (copying it
    // chunk by chunk here measured 150–300 ms on Cloudflare, over the
    // Workers Free limit of 10 ms).
    const {readable, writable} = new FixedLengthStream(part.size);
    const pump = (async () => {
      const w = writable.getWriter();
      await w.write(head);
      w.releaseLock();
      reader.releaseLock();
      await request.body.pipeTo(writable);
    })();
    try {
      await Promise.all([env.MEDIA.put(part.key, readable, {httpMetadata, sha256: part.sha256}), pump]);
    } catch {
      await env.MEDIA.delete(part.key);
      throw new HttpError(400, 'The file arrived damaged or incomplete. Please try again.');
    }
  } else {
    const bytes = new Uint8Array(await request.arrayBuffer());
    const v = sniff(bytes);
    if (!v || v.type !== part.type || v.width !== part.width || v.height !== part.height) throw new HttpError(400, 'A resized version is not what was declared.');
    const orig = manifest.originalSize;
    if (orig) {
      const r = v.width / v.height;
      if (Math.abs(r - orig.width / orig.height) > 0.02 && Math.abs(r - orig.height / orig.width) > 0.02) throw new HttpError(400, 'A resized version does not match the original proportions.');
      if (v.width > Math.max(orig.width, orig.height) + 2) throw new HttpError(400, 'A resized version is larger than the original.');
    }
    try {
      await env.MEDIA.put(part.key, bytes, {httpMetadata, sha256: part.sha256});
    } catch {
      throw new HttpError(400, 'A resized version arrived damaged. Please try again.');
    }
  }
  manifest.received[part.name] = true;
  await env.DB.prepare('UPDATE uploads SET manifest = ? WHERE asset_id = ?').bind(JSON.stringify(manifest), id).run();
  return json({ok: true});
}

/* ------------------------------------------------------------ upload: commit */

export async function commitUpload(request, env, id) {
  const session = await requireSession(request, env);
  const row = await env.DB.prepare('SELECT user_id, manifest FROM uploads WHERE asset_id = ?').bind(id).first();
  if (!row || row.user_id !== session.user.id) throw new HttpError(410, 'The upload expired. Please try again.');
  const manifest = JSON.parse(row.manifest);
  // The original must have been received first (it carries the real size check).
  for (const p of manifest.parts) {
    const obj = await env.MEDIA.head(p.key);
    const sum = obj?.checksums?.sha256 ? [...new Uint8Array(obj.checksums.sha256)].map(x => x.toString(16).padStart(2, '0')).join('') : null;
    if (!obj || obj.size !== p.size || (sum && sum !== p.sha256)) throw new HttpError(400, 'Part of the upload is missing. Please try again.');
  }
  const t = now();
  let variants;
  let width = null;
  let height = null;
  if (manifest.kind === 'video') {
    const p = manifest.parts[0];
    variants = [{url: `/media/${id}.mp4`, key: p.key, width: null, bytes: p.size}];
  } else {
    variants = manifest.parts.filter(p => p.name !== 'original').sort((a, b) => a.width - b.width)
      .map(p => ({url: `/${p.key.replace(/^public\//, 'media/')}`, key: p.key, width: p.width, height: p.height, bytes: p.size, type: p.type}));
    width = manifest.originalSize?.width ?? variants.at(-1).width;
    height = manifest.originalSize?.height ?? variants.at(-1).height;
  }
  const original = manifest.parts.find(p => p.name === 'original');
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO assets (id, kind, mime, filename, alt, width, height, bytes, variants, original_key, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, manifest.kind, original.type, manifest.filename, manifest.alt, width, height, original.size, JSON.stringify(variants), manifest.kind === 'video' ? null : original.key, t, session.user.id),
    env.DB.prepare('DELETE FROM uploads WHERE asset_id = ?').bind(id),
  ]);
  await audit(env, session.user.id, 'media.upload', `${id} ${manifest.kind} ${manifest.filename}`);
  return json({asset: assetRow(await env.DB.prepare('SELECT * FROM assets WHERE id = ?').bind(id).first())}, 201);
}

/* ------------------------------------------------------------ edit / delete */

export async function updateMedia(request, env, id) {
  const session = await requireSession(request, env);
  const body = await readJson(request, 4096);
  const alt = typeof body.alt === 'string' ? body.alt.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300) : null;
  if (alt == null) throw new HttpError(400, 'Nothing to update.');
  const r = await env.DB.prepare('UPDATE assets SET alt = ? WHERE id = ?').bind(alt, id).run();
  if (!r.meta.changes) throw new HttpError(404, 'That file no longer exists.');
  await audit(env, session.user.id, 'media.alt', id);
  return json({ok: true});
}

export async function deleteMedia(request, env, id) {
  const session = await requireSession(request, env);
  if (!/^[a-f0-9]{32}$/.test(id)) throw new HttpError(404, 'That file no longer exists.');
  const row = await env.DB.prepare('SELECT * FROM assets WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(404, 'That file no longer exists.');
  const {results} = await env.DB.prepare('SELECT ref FROM media_refs WHERE asset_id = ? LIMIT 20').bind(id).all();
  if (results.length) {
    throw new HttpError(409, 'This file is still used by the site or by a version you can restore, so it cannot be deleted.', {usedIn: describe(results.map(r => r.ref))});
  }
  const keys = JSON.parse(row.variants).map(v => v.key);
  if (row.original_key) keys.push(row.original_key);
  await env.MEDIA.delete(keys);
  await env.DB.prepare('DELETE FROM assets WHERE id = ?').bind(id).run();
  await audit(env, session.user.id, 'media.delete', `${id} ${row.filename}`);
  return json({ok: true});
}

/* GET /media/<file>: only public/ keys, never originals; range requests for
   video; long immutable caching because names are content hashes. */
export async function serveMedia(request, env, file) {
  if (!/^[a-f0-9]{32}(?:-w\d{2,4})?\.(?:webp|jpg|mp4)$/.test(file)) return new Response('Not found', {status: 404});
  const key = `public/${file}`;
  const range = request.headers.get('Range');
  const obj = await env.MEDIA.get(key, range ? {range: request.headers} : undefined);
  if (!obj) return new Response('Not found', {status: 404});
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('ETag', obj.httpEtag);
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Disposition', 'inline');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
  if (range && obj.range) {
    const start = obj.range.offset ?? 0;
    const end = start + (obj.range.length ?? obj.size) - 1;
    headers.set('Content-Range', `bytes ${start}-${end}/${obj.size}`);
    return new Response(request.method === 'HEAD' ? null : obj.body, {status: 206, headers});
  }
  headers.set('Content-Length', String(obj.size));
  return new Response(request.method === 'HEAD' ? null : obj.body, {status: 200, headers});
}
