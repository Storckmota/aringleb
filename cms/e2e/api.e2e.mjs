/* Group "api": the Worker's security and storage, no browser.
   Local (workerd + local D1/R2): npm run test:e2e -- api
   Remote dev Worker on Cloudflare: node scripts/dev-remote.mjs test, which
   sets CMS_E2E_WORKER / CMS_E2E_PANEL to the dev Worker's URL (it serves its
   own editor, so both are the same origin) and runs with password sign-in
   off, as in production. */

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash, randomBytes} from 'node:crypto';
import {createSoftPasskey} from '../test/soft-authenticator.mjs';
import {readInvite} from './env.mjs';

const W = process.env.CMS_E2E_WORKER || 'http://localhost:8787';      // the Worker itself
const PANEL = process.env.CMS_E2E_PANEL || 'http://localhost:4173';  // the editor's origin (Netlify in production)
const RP_ID = new URL(PANEL).hostname;                                // passkeys are bound to it

const SITE = resolve(import.meta.dirname, '../..');
const sha = buf => createHash('sha256').update(buf).digest('hex');

function client(origin = PANEL) {
  let cookie = '';
  let csrf = '';
  const call = async (path, {method = 'GET', json, body, headers = {}, raw = false, noCsrf = false, from = origin} = {}) => {
    const h = {...headers};
    if (from) h.Origin = from;
    if (cookie) h.Cookie = cookie;
    if (method !== 'GET' && csrf && !noCsrf) h['X-CSRF-Token'] = csrf;
    if (json !== undefined) h['Content-Type'] = 'application/json';
    const res = await fetch(`${W}${path}`, {method, headers: h, body: json !== undefined ? JSON.stringify(json) : body, duplex: 'half'});
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    if (raw) return res;
    const data = await res.json().catch(() => ({}));
    if (data.csrf) csrf = data.csrf;
    return {status: res.status, data, headers: res.headers};
  };
  return {call, get cookie() { return cookie; }};
}

async function registerWith(pk, token, c) {
  const o = await c.call('/api/auth/passkey/register/options', {method: 'POST', json: {token}});
  if (o.status !== 200) return o;
  const cred = await pk.register({rpId: RP_ID, origin: PANEL, challenge: o.data.publicKey.challenge});
  return c.call('/api/auth/passkey/register', {method: 'POST', json: {token, challengeId: o.data.challengeId, credential: cred, label: 'Test device'}});
}

async function signInWith(pk, c, opts = {}) {
  const o = await c.call('/api/auth/passkey/login/options', {method: 'POST', json: {}});
  const assertion = await pk.sign({rpId: RP_ID, origin: opts.origin || PANEL, challenge: o.data.publicKey.challenge, ...opts});
  return {res: await c.call('/api/auth/passkey/login', {method: 'POST', json: {challengeId: o.data.challengeId, credential: assertion}}), challengeId: o.data.challengeId, assertion};
}

const pk = await createSoftPasskey();
const editor = client();

/* ------------------------------------------------------------ sign-in */

test('passkey: an invite link registers a passkey and signs in', async () => {
  const token = await readInvite('passkey@example.test');
  const r = await registerWith(pk, token, editor);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(editor.cookie, /^__Host-aringleb_cms=/);
  assert.equal((await editor.call('/api/docs')).status, 200);
  const again = await registerWith(await createSoftPasskey(), token, client());
  assert.equal(again.status, 410, 'an invite link works once');
});

test('passkey: sign-in works, and every forgery is refused', async () => {
  const c = client();
  assert.equal((await signInWith(pk, c)).res.status, 200);
  assert.equal((await c.call('/api/docs')).status, 200);

  assert.equal((await signInWith(pk, client(), {tamper: true})).res.status, 401, 'tampered signature');
  assert.equal((await signInWith(pk, client(), {flags: 0x01})).res.status, 401, 'no user verification (Face ID / PIN)');
  assert.equal((await signInWith(pk, client(), {origin: 'https://evil.example'})).res.status, 403, 'response made for another site');
  assert.equal((await signInWith(pk, client(), {count: 1})).res.status, 403, 'signature counter went backwards: cloned key');
  assert.equal((await signInWith(await createSoftPasskey(), client())).res.status, 401, 'unknown passkey');

  const c2 = client();
  const {challengeId, assertion} = await signInWith(pk, c2);
  const replay = await c2.call('/api/auth/passkey/login', {method: 'POST', json: {challengeId, credential: assertion}});
  assert.equal(replay.status, 400, 'a challenge is single use');

  const foreign = client('https://evil.example');
  assert.equal((await foreign.call('/api/auth/passkey/login/options', {method: 'POST', json: {}})).status, 403, 'sign-in pages on other origins cannot even start');
});

test('password sign-in: off where it should be; where on (development), it locks after repeated failures', async () => {
  const c = client();
  const probe = await c.call('/api/auth/me');
  if (!probe.data.passwordLogin) {
    const r = await c.call('/api/auth/login', {method: 'POST', json: {email: 'passkey@example.test', password: 'any-password-at-all'}});
    assert.equal(r.status, 403, 'password sign-in is refused when PASSWORD_LOGIN is not on');
    return;
  }
  for (let i = 0; i < 5; i++) assert.equal((await c.call('/api/auth/login', {method: 'POST', json: {email: 'lockout@example.test', password: 'wrong-password-1'}})).status, 401);
  const locked = await c.call('/api/auth/login', {method: 'POST', json: {email: 'lockout@example.test', password: 'Temporary-Local-Pass-2026'}});
  assert.equal(locked.status, 429);
});

test('every editing endpoint refuses requests without a session; writes need CSRF and our origin', async () => {
  const anon = client();
  for (const [method, path] of [['GET', '/api/docs'], ['PUT', '/api/docs/home'], ['POST', '/api/publish'], ['GET', '/api/media'], ['POST', '/api/media/uploads'],
    ['POST', '/api/media/uploads/0123456789abcdef0123456789abcdef/commit'], ['DELETE', '/api/media/0123456789abcdef0123456789abcdef'], ['GET', '/api/releases'], ['POST', '/api/auth/invite']]) {
    assert.equal((await anon.call(path, {method, json: method === 'GET' ? undefined : {}})).status, 401, `${method} ${path}`);
  }
  const docs = (await editor.call('/api/docs')).data;
  const put = (o = {}) => editor.call('/api/docs/home', {method: 'PUT', json: {rev: docs.docs.home.rev, data: docs.docs.home.data}, ...o});
  assert.equal((await put({noCsrf: true})).status, 403, 'no CSRF token');
  assert.equal((await put({from: 'https://evil.example'})).status, 403, 'another origin');
  assert.equal((await fetch(`${W}/api/public/release`)).status, 200, 'the published release is public by design');
});

/* ------------------------------------------------------------ uploads */

async function upload(c, {file, buf, variants = [], kind = 'image', declare = {}, sendOverride = {}}) {
  const orig = buf || await readFile(file);
  const vs = await Promise.all(variants.map(async ([p, w, h, type = 'image/webp']) => ({buf: await readFile(p), width: w, height: h, type})));
  const begin = await c.call('/api/media/uploads', {method: 'POST', json: {
    kind, filename: file.split(/[\\/]/).pop(),
    original: {size: orig.length, type: kind === 'video' ? 'video/mp4' : 'image/jpeg', sha256: sha(orig), ...declare},
    variants: vs.map(v => ({width: v.width, height: v.height, size: v.buf.length, type: v.type, sha256: sha(v.buf)})),
  }});
  if (begin.status !== 200 || begin.data.duplicate) return {begin};
  const put = async (name, buf, extra = {}) => {
    const res = await fetch(`${begin.data.uploadBase}/api/media/uploads/${begin.data.id}/${name}`, {
      method: 'PUT', body: buf, headers: {Authorization: `Bearer ${begin.data.token}`, 'Content-Type': 'application/octet-stream', Origin: PANEL, ...extra},
    });
    return {status: res.status, data: await res.json().catch(() => ({})), headers: res.headers};
  };
  const parts = [await put('original', sendOverride.original || orig)];
  for (const v of vs) parts.push(await put(`w${v.width}`, v.buf));
  const commit = await c.call(`/api/media/uploads/${begin.data.id}/commit`, {method: 'POST', json: {}});
  return {begin, parts, commit};
}

const BIG = resolve(SITE, 'assets/img/DSC_4157.jpg');
// A copy that is new on every run: bytes after the JPEG's end marker change
// its checksum (the asset id) but not the picture. A persistent database (the
// dev Worker) would otherwise answer "duplicate" once a publication uses it,
// and publications are kept forever.
const BIG_BUF = Buffer.concat([await readFile(BIG), randomBytes(16)]);
const BIG_VARIANTS = [[resolve(SITE, 'assets/img/DSC_4157-800.webp'), 800, 1200], [resolve(SITE, 'assets/img/DSC_4157-1400.webp'), 1400, 2100], [resolve(SITE, 'assets/img/DSC_4157-2000.webp'), 2000, 3000]];
let bigAsset;

test('a 21 MB camera photo uploads in parts, checked by type, size and checksum', async () => {
  const pre = await fetch(`${W}/api/media/uploads/0123456789abcdef0123456789abcdef/original`, {method: 'OPTIONS', headers: {Origin: PANEL, 'Access-Control-Request-Method': 'PUT'}});
  // Cross-origin (editor on Netlify → Worker): the editor origin is allowed.
  // Same origin (the dev Worker serving its own editor): no CORS needed.
  assert.equal(pre.headers.get('access-control-allow-origin'), PANEL === W ? null : PANEL, 'the editor origin may send upload parts');
  const evilPre = await fetch(`${W}/api/media/uploads/0123456789abcdef0123456789abcdef/original`, {method: 'OPTIONS', headers: {Origin: 'https://evil.example', 'Access-Control-Request-Method': 'PUT'}});
  assert.equal(evilPre.headers.get('access-control-allow-origin'), null, 'other origins may not');

  const t = Date.now();
  const r = await upload(editor, {file: BIG, buf: BIG_BUF, variants: BIG_VARIANTS});
  assert.equal(r.begin.status, 200, JSON.stringify(r.begin.data));
  for (const p of r.parts) assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.equal(r.commit.status, 201, JSON.stringify(r.commit.data));
  bigAsset = r.commit.data.asset;
  assert.equal(bigAsset.width, 5504);
  assert.equal(bigAsset.variants.length, 3);
  console.log(`    upload of ${BIG_BUF.length} bytes + 3 sizes: ${Date.now() - t} ms`);
  const served = await fetch(`${W}${bigAsset.variants[0].url}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/webp');
  assert.equal((await fetch(`${W}/media/${bigAsset.id}.jpg`)).status, 404, 'the original is never served');
});

test('uploads refuse wrong checksums, disguised files, bad tokens and over-quota files', async t => {
  const photo = resolve(SITE, 'assets/img/social-5.jpg');
  const variant = [[resolve(SITE, 'assets/img/social-5.jpg'), 640, 1136, 'image/jpeg']];
  // Declared checksum does not match what arrives.
  const tampered = Buffer.from(await readFile(photo));
  tampered[tampered.length - 10] ^= 0xff;
  const bad = await upload(editor, {file: photo, variants: variant, sendOverride: {original: tampered}});
  assert.equal(bad.parts[0].status, 400, `checksum mismatch → ${bad.parts[0].status} ${JSON.stringify(bad.parts[0].data)}`);
  assert.equal(bad.commit.status, 400, 'nothing incomplete can be committed');

  // A PNG declared as a JPEG.
  const png = resolve(SITE, 'assets/img/MIC_0309.png');
  const disguised = await upload(editor, {file: png, variants: variant});
  assert.equal(disguised.begin.status, 200, 'the declaration alone looks fine');
  assert.equal(disguised.parts[0].status, 415, `the bytes say PNG, not JPEG → ${disguised.parts[0].status}`);
  assert.equal(disguised.commit.status, 400);

  // Forged token.
  const forged = await fetch(`${W}/api/media/uploads/0123456789abcdef0123456789abcdef/original`, {method: 'PUT', body: 'x'.repeat(200), headers: {Authorization: 'Bearer 0123456789abcdef0123456789abcdef.1.9999999999999.AAAA', Origin: PANEL}});
  assert.equal(forged.status, 401);

  // Storage cap (MEDIA_QUOTA_MB=50 locally; 1000 on the dev Worker, so
  // repeated runs fit). It can be exceeded only while the free space is
  // smaller than the largest video allowed (79 MB declared here).
  const VIDEO = 79 * 1024 * 1024;
  const {storage} = (await editor.call('/api/media')).data;
  if (storage.quota - storage.used >= VIDEO) {
    t.diagnostic(`quota not testable here: ${Math.round((storage.quota - storage.used) / 1048576)} MB free (covered by the local run)`);
    return;
  }
  const over = await editor.call('/api/media/uploads', {method: 'POST', json: {kind: 'video', filename: 'big.mp4', original: {size: VIDEO, type: 'video/mp4', sha256: 'a'.repeat(64)}}});
  assert.equal(over.status, 507, JSON.stringify(over.data));
});

/* ------------------------------------------------------- reference index */

test('a file used by a draft, a saved version or a publication cannot be deleted', async () => {
  const docs = (await editor.call('/api/docs')).data;
  const home = docs.docs.home.data;
  const before = structuredClone(home.about.image);
  home.about.image = {src: bigAsset.variants.at(-1).url, alt: 'Test', width: 2000, height: 3000, srcset: bigAsset.variants.map(v => [v.url, v.width]), asset: bigAsset.id};
  const saved = await editor.call('/api/docs/home', {method: 'PUT', json: {rev: docs.docs.home.rev, data: home}});
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal((await editor.call(`/api/media/${bigAsset.id}`, {method: 'DELETE'})).status, 409, 'used by the Home draft');

  home.about.image = before;
  const back = await editor.call('/api/docs/home', {method: 'PUT', json: {rev: saved.data.rev, data: home}});
  assert.equal(back.status, 200);
  const list = (await editor.call('/api/media')).data;
  const entry = list.assets.find(a => a.id === bigAsset.id);
  assert.ok(entry, 'listed');
  // The draft no longer uses it, but the version saved before still does
  // only if history captured it; either way deletion must agree with the index.
  const del = await editor.call(`/api/media/${bigAsset.id}`, {method: 'DELETE'});
  assert.equal(del.status, entry.usedIn.length ? 409 : 200, `usedIn=${entry.usedIn} → ${del.status}`);
});

test('a file nobody uses can be deleted, and is gone from storage', async () => {
  const photo = resolve(SITE, 'assets/img/social-4.jpg');
  const r = await upload(editor, {file: photo, variants: [[photo, 640, 1136, 'image/jpeg']]});
  assert.equal(r.commit.status, 201, JSON.stringify(r.commit.data));
  const a = r.commit.data.asset;
  assert.equal((await editor.call(`/api/media/${a.id}`, {method: 'DELETE'})).status, 200);
  assert.equal((await fetch(`${W}${a.variants[0].url}`)).status, 404);
});

test('video files are served with partial content (Safari)', async () => {
  const video = resolve(SITE, 'public/assets/video/social-6.mp4');
  const r = await upload(editor, {file: video, kind: 'video'});
  // On a database that persists between runs (the dev Worker on Cloudflare)
  // the same file is already stored: the Worker answers "duplicate" with it.
  const asset = r.begin.data.duplicate ? r.begin.data.asset : (assert.equal(r.commit.status, 201, JSON.stringify(r.commit.data)), r.commit.data.asset);
  const res = await fetch(`${W}${asset.variants[0].url}`, {headers: {Range: 'bytes=1000-1999'}});
  assert.equal(res.status, 206);
  assert.equal((await res.arrayBuffer()).byteLength, 1000);
});
