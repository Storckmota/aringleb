/* Drafts, history, publishing.

   Drafts: one row per document. Saving requires the revision the editor
   started from; a mismatch (another tab or person saved in between) is a
   409 and nothing is overwritten.
   History: a snapshot is kept when a document is first changed after a
   pause (10 min) or by another person, on every restore, and on publish —
   enough to go back without filling the database with keystrokes.
   Publishing: all drafts are validated strictly, frozen into an immutable
   release, and the website rebuild is requested once.
   News: the history copy of the news document keeps every article, so a
   restore brings drafts back too; the release (what the website build
   reads) gets only the articles marked "On the website" (publicNews). */

import {HttpError, json, readJson, now, audit} from './http.mjs';
import {requireSession, sha256Hex} from './auth.mjs';
import {validateDoc} from '../../shared/validate.mjs';
import {DOC_IDS} from '../../shared/schema.mjs';
import {trackingWarnings} from '../../shared/tracking.mjs';
import {publicNews, newsFingerprint} from '../../shared/news.mjs';
import {isDevelopment} from './config.mjs';
import {refStatements, refStatementsForIds, assetIdsIn, revisionRef, pruneRefStatement} from './media.mjs';

const SNAPSHOT_GAP_MS = 10 * 60 * 1000;
const KEEP_REVISIONS = 200;
const PUBLISH_COOLDOWN_MS = 60 * 1000;

/* The revision a publication froze for a document. Publications made before
   a document existed (News, added after the import) do not list it: it was
   then at revision 1, its seeded empty state, so that is what they mean. */
const ADDED_LATER = ['news'];
export function releasedRev(revs, id) {
  return revs?.[id] ?? (ADDED_LATER.includes(id) ? 1 : undefined);
}

/* News is one document for drafts and published articles alike, so every
   draft edit gives it a new revision. The website shows only its articles
   marked "On the website" (publicNews), so News counts as changed when that
   part differs from what the latest publication put on the website, whose
   hash each publication keeps (none: a publication from before News, when
   there were no articles). Editing a draft is saved and not offered for
   publishing: a rebuild would change nothing on the website. The hash is of
   the stored draft, here, on save and at publish alike. */
const newsPublicHash = news => sha256Hex(newsFingerprint(news));
let emptyNewsHash;
const releasedNewsHash = release => release.news_public ?? (emptyNewsHash ??= newsPublicHash({articles: []}));

async function newsUnpublished(env, news) {
  const release = await latestRelease(env);
  return Boolean(release) && await newsPublicHash(news) !== await releasedNewsHash(release);
}

function assertDocId(id) {
  if (!DOC_IDS.includes(id)) throw new HttpError(404, 'Unknown page.');
}

async function loadDocs(env) {
  const {results} = await env.DB.prepare('SELECT id, data, rev, updated_at, updated_by FROM documents').all();
  return Object.fromEntries(results.map(r => [r.id, {data: JSON.parse(r.data), rev: r.rev, updatedAt: r.updated_at, updatedBy: r.updated_by}]));
}

/* The latest publication, without its content (the whole site): the page
   list, publish and the status poll need only its revisions and state, and
   parsing the site on each of those requests is CPU that the Workers Free
   limit (10 ms) cannot spare. */
async function latestRelease(env) {
  const row = await env.DB.prepare('SELECT id, revs, note, created_at, created_by, deploy_status, deploy_detail, news_public FROM releases ORDER BY id DESC LIMIT 1').first();
  return row ? {...row, revs: JSON.parse(row.revs)} : null;
}

export async function listDocs(request, env) {
  await requireSession(request, env);
  const docs = await loadDocs(env);
  const release = await latestRelease(env);
  const changed = [];
  for (const id of DOC_IDS) {
    if (!docs[id] || !release || releasedRev(release.revs, id) === docs[id].rev) continue;
    if (id === 'news' && await newsPublicHash(docs.news.data) === await releasedNewsHash(release)) continue;
    changed.push(id);
  }
  return json({
    docs,
    release: release && {id: release.id, createdAt: release.created_at, note: release.note, deployStatus: release.deploy_status},
    changed,
  });
}

export async function saveDoc(request, env, id) {
  assertDocId(id);
  const session = await requireSession(request, env);
  const body = await readJson(request);
  if (!Number.isInteger(body.rev)) throw new HttpError(400, 'Missing revision.');
  const {value, errors} = validateDoc(id, body.data, {mode: 'draft'});
  // Draft-mode errors are shape/size problems; the cleaned value is safe to
  // store, but the editor should know what was changed or refused.
  const current = await env.DB.prepare('SELECT data, rev, updated_at, updated_by FROM documents WHERE id = ?').bind(id).first();
  if (!current) throw new HttpError(404, 'Unknown page.');
  if (current.rev !== body.rev) {
    throw new HttpError(409, 'This page was changed in another window or by someone else. Reload to see the latest version.', {conflict: true, rev: current.rev});
  }
  const data = JSON.stringify(value);
  if (data === current.data) return json({rev: current.rev, errors, unchanged: true});
  const t = now();
  const statements = [];
  const quietFor = Date.now() - Date.parse(current.updated_at);
  if (quietFor > SNAPSHOT_GAP_MS || current.updated_by !== session.user.id) {
    statements.push(env.DB.prepare('INSERT INTO revisions (doc_id, rev, data, created_at, created_by, kind) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, current.rev, current.data, current.updated_at, current.updated_by, 'save'));
    // The files of the version kept are those of the draft it was: copied
    // from the draft's index by SQL (this batch replaces that index only
    // further down) rather than parsed and scanned again here, which a large
    // News document would pay for in CPU time.
    const prevRef = revisionRef(id, current.rev);
    statements.push(
      env.DB.prepare('DELETE FROM media_refs WHERE ref = ?').bind(prevRef),
      env.DB.prepare('INSERT OR IGNORE INTO media_refs (asset_id, ref) SELECT asset_id, ? FROM media_refs WHERE ref = ?').bind(prevRef, `draft:${id}`));
  }
  // The rev check in WHERE makes the write itself conditional, so two saves
  // racing past the check above cannot both succeed.
  const updateAt = statements.length;
  statements.push(env.DB.prepare('UPDATE documents SET data = ?, rev = rev + 1, updated_at = ?, updated_by = ? WHERE id = ? AND rev = ?')
    .bind(data, t, session.user.id, id, body.rev));
  // If the guarded update matches nothing (a conflict, reported below), the
  // index may list a file as used until the next save: the safe direction,
  // it can only block a deletion, never allow a wrong one.
  statements.push(...refStatements(env, `draft:${id}`, value));
  const results = await env.DB.batch(statements);
  if (!results[updateAt].meta.changes) throw new HttpError(409, 'This page was changed in another window. Reload to see the latest version.', {conflict: true});
  await prune(env, id);
  const extra = id === 'tracking' ? {warnings: trackingWarnings(value)}
    // Whether this save leaves something for Publish (see newsPublicHash).
    : id === 'news' ? {unpublished: await newsUnpublished(env, value)}
    : {};
  return json({rev: body.rev + 1, errors, updatedAt: t, ...extra});
}

async function prune(env, id) {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM revisions WHERE doc_id = ? AND kind != 'publish' AND id NOT IN (
      SELECT id FROM revisions WHERE doc_id = ? ORDER BY id DESC LIMIT ?)`).bind(id, id, KEEP_REVISIONS),
    pruneRefStatement(env, id),
  ]);
}

export async function listRevisions(request, env, id) {
  assertDocId(id);
  await requireSession(request, env);
  const {results} = await env.DB.prepare(`SELECT r.id, r.rev, r.created_at, r.kind, u.name AS by
    FROM revisions r LEFT JOIN users u ON u.id = r.created_by WHERE r.doc_id = ? ORDER BY r.id DESC LIMIT 100`).bind(id).all();
  return json({revisions: results});
}

export async function getRevision(request, env, id, revId) {
  assertDocId(id);
  await requireSession(request, env);
  const row = await env.DB.prepare('SELECT id, rev, data, created_at, kind FROM revisions WHERE doc_id = ? AND id = ?').bind(id, revId).first();
  if (!row) throw new HttpError(404, 'That version no longer exists.');
  return json({...row, data: JSON.parse(row.data)});
}

/* Put an earlier version back into the draft. The current draft is kept in
   history first, so a restore can itself be undone. Nothing is published. */
/* Statements that put an earlier version of one page back into its draft.
   The current draft is copied into history by SQL (not read and parsed
   here), and its file index is copied from the draft's own entries: only
   the version being restored is validated and scanned. Workers Free allows
   10 ms of CPU per request, and a whole-site restore touches every page. */
function restoreStatements(env, session, id, currentRev, data, t) {
  const {value} = validateDoc(id, data, {mode: 'draft'});
  const prevRef = revisionRef(id, currentRev);
  return [
    env.DB.prepare(`INSERT INTO revisions (doc_id, rev, data, created_at, created_by, kind)
      SELECT id, rev, data, ?, ?, 'restore' FROM documents WHERE id = ? AND rev = ?`).bind(t, session.user.id, id, currentRev),
    env.DB.prepare('DELETE FROM media_refs WHERE ref = ?').bind(prevRef),
    env.DB.prepare('INSERT OR IGNORE INTO media_refs (asset_id, ref) SELECT asset_id, ? FROM media_refs WHERE ref = ?').bind(prevRef, `draft:${id}`),
    env.DB.prepare('UPDATE documents SET data = ?, rev = rev + 1, updated_at = ?, updated_by = ? WHERE id = ? AND rev = ?')
      .bind(JSON.stringify(value), t, session.user.id, id, currentRev),
    ...refStatements(env, `draft:${id}`, value),
  ];
}

async function currentRevs(env) {
  const {results} = await env.DB.prepare('SELECT id, rev FROM documents').all();
  return Object.fromEntries(results.map(r => [r.id, r.rev]));
}

export async function restoreRevision(request, env, id, revId) {
  assertDocId(id);
  const session = await requireSession(request, env);
  const row = await env.DB.prepare('SELECT data FROM revisions WHERE doc_id = ? AND id = ?').bind(id, revId).first();
  if (!row) throw new HttpError(404, 'That version no longer exists.');
  const revs = await currentRevs(env);
  if (revs[id] == null) throw new HttpError(404, 'Unknown page.');
  await env.DB.batch(restoreStatements(env, session, id, revs[id], JSON.parse(row.data), now()));
  await audit(env, session.user.id, 'restore', `${id} from revision ${revId}`);
  return json({ok: true});
}

export async function listReleases(request, env) {
  await requireSession(request, env);
  const {results} = await env.DB.prepare(`SELECT r.id, r.note, r.created_at, r.deploy_status, r.deploy_detail, u.name AS by
    FROM releases r LEFT JOIN users u ON u.id = r.created_by ORDER BY r.id DESC LIMIT 100`).all();
  return json({releases: results});
}

export async function restoreRelease(request, env, releaseId) {
  const session = await requireSession(request, env);
  const rel = await env.DB.prepare('SELECT revs FROM releases WHERE id = ?').bind(releaseId).first();
  if (!rel) throw new HttpError(404, 'That publication no longer exists.');
  const relRevs = JSON.parse(rel.revs);
  const body = await readJson(request, 4096).catch(() => ({}));
  const ids = Array.isArray(body.docs) && body.docs.length ? body.docs.filter(d => DOC_IDS.includes(d)) : DOC_IDS;
  const revs = await currentRevs(env);
  // A page whose draft is still at the revision that publication froze is
  // already that version: nothing to restore.
  const todo = ids.filter(id => revs[id] != null && relRevs[id] != null && revs[id] !== relRevs[id]);
  if (todo.length) {
    // Each page as published is kept in history; read just those pages
    // rather than parsing the whole site. Older publications (the import)
    // have no such copy, and are read from the publication itself.
    const pages = await publishedPages(env, todo.map(id => [id, relRevs[id]]));
    const missing = todo.filter(id => !(id in pages));
    if (missing.length) {
      const full = JSON.parse((await env.DB.prepare('SELECT data FROM releases WHERE id = ?').bind(releaseId).first()).data);
      for (const id of missing) if (full[id]) pages[id] = JSON.stringify(full[id]);
    }
    const t = now();
    await env.DB.batch(todo.filter(id => id in pages).flatMap(id => restoreStatements(env, session, id, revs[id], JSON.parse(pages[id]), t)));
    await audit(env, session.user.id, 'restore', `${todo.join(', ')} from release ${releaseId}`);
  }
  return json({ok: true, restored: todo});
}

/* The JSON of pages exactly as they were published, from history, for the
   given [page, revision] pairs: {page: json}. Pages without a copy are left out. */
async function publishedPages(env, pairs) {
  if (!pairs.length) return {};
  const where = pairs.map(() => '(doc_id = ? AND rev = ?)').join(' OR ');
  const {results} = await env.DB.prepare(`SELECT doc_id, data FROM revisions WHERE kind = 'publish' AND (${where}) ORDER BY id`)
    .bind(...pairs.flat()).all();
  return Object.fromEntries(results.map(r => [r.doc_id, r.data]));
}

/* Production publishes only when it can rebuild the website. Without the
   Netlify build hook, a publication would be recorded in the CMS while
   aringleb.com stays as it was, so it is refused before anything is written:
   the drafts stay saved, and nothing looks published that is not. Development
   has no website by design and keeps publishing into the CMS only. */
export function assertCanPublish(env) {
  if (!env.DEPLOY_HOOK_URL && !isDevelopment(env)) {
    throw new HttpError(503, 'Publishing is not available yet: the website rebuild is not configured. Nothing was published and aringleb.com did not change; your changes are saved as a draft. Please tell your administrator.', {code: 'deploy_hook_missing'});
  }
}

export async function publish(request, env) {
  const session = await requireSession(request, env);
  assertCanPublish(env);
  const body = await readJson(request, 8192).catch(() => ({}));
  const note = typeof body.note === 'string' ? body.note.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200) : '';

  const last = await latestRelease(env);
  if (last && Date.now() - Date.parse(last.created_at) < PUBLISH_COOLDOWN_MS && last.deploy_status === 'requested') {
    throw new HttpError(429, 'The website is already being updated. Please wait a minute before publishing again.');
  }
  const {results: rows} = await env.DB.prepare('SELECT id, data, rev FROM documents').all();
  const byId = Object.fromEntries(rows.map(r => [r.id, r]));
  const problems = [];
  const revs = {};
  for (const id of DOC_IDS) {
    if (byId[id]) revs[id] = byId[id].rev;
    else problems.push({doc: id, path: '', message: 'This page has no content yet.'});
  }
  if (problems.length) throw new HttpError(422, 'Some fields need attention before the site can be published.', {problems});
  // News drafts parsed once here, reused below (CPU: News can be large).
  const parsed = {};
  const draftOf = id => parsed[id] ??= JSON.parse(byId[id].data);
  const newsKept = last && releasedRev(last.revs, 'news') === revs.news;
  const newsHash = newsKept ? await releasedNewsHash(last) : await newsPublicHash(draftOf('news'));
  const sameOnWebsite = id => releasedRev(last.revs, id) === revs[id];
  if (last && DOC_IDS.every(id => id === 'news' || sameOnWebsite(id)) && (newsKept || newsHash === await releasedNewsHash(last))) {
    throw new HttpError(409, 'There are no new changes to publish. Draft articles are kept in the editor and are not published until they are set to “On the website”.');
  }

  // Only pages changed since the last publication are validated, serialized
  // and scanned for files. The others are taken exactly as they were last
  // published (kept in history), so publishing costs CPU in proportion to
  // what changed, not to the size of the whole site (Workers Free: 10 ms).
  const unchanged = last ? DOC_IDS.filter(id => releasedRev(last.revs, id) === revs[id]) : [];
  const pageJson = await publishedPages(env, unchanged.map(id => [id, revs[id]]));
  const reused = Object.keys(pageJson);
  const pageIds = {};
  const values = {};
  for (const id of DOC_IDS) {
    if (id in pageJson) continue;
    const {value, errors} = validateDoc(id, draftOf(id), {mode: 'publish'});
    for (const e of errors) problems.push({doc: id, ...e});
    pageJson[id] = JSON.stringify(value);
    pageIds[id] = assetIdsIn(value);
    values[id] = value;
  }
  if (problems.length) throw new HttpError(422, 'Some fields need attention before the site can be published.', {problems});
  // News: the website gets only the articles marked "On the website", without
  // the Instagram caption and video; drafts stay in the CMS.
  const news = publicNews(values.news ?? JSON.parse(pageJson.news));
  const releaseDoc = {...pageJson, news: JSON.stringify(news)};
  // Same JSON, in the same key order, as stringifying the whole snapshot.
  const releaseJson = `{${DOC_IDS.map(id => `${JSON.stringify(id)}:${releaseDoc[id]}`).join(',')}}`;

  const t = now();
  const inserted = await env.DB.prepare('INSERT INTO releases (data, revs, note, created_at, created_by, deploy_status, news_public) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .bind(releaseJson, JSON.stringify(revs), note || null, t, session.user.id, 'requested', newsHash).first();
  const releaseId = inserted.id;
  const releaseRef = `release:${releaseId}`;
  const changed = DOC_IDS.filter(id => !reused.includes(id));
  const releaseIds = new Set([...changed.filter(id => id !== 'news').flatMap(id => [...pageIds[id]]), ...assetIdsIn(news)]);
  await env.DB.batch([
    // A history copy of each page as published (unchanged pages have one).
    ...changed.flatMap(id => [
      env.DB.prepare('INSERT INTO revisions (doc_id, rev, data, created_at, created_by, kind) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, revs[id], pageJson[id], t, session.user.id, 'publish'),
      ...refStatementsForIds(env, revisionRef(id, revs[id]), pageIds[id]),
    ]),
    // The files this publication uses: scanned for changed pages, copied
    // from the history copy's index for the others.
    ...refStatementsForIds(env, releaseRef, releaseIds),
    ...reused.filter(id => id !== 'news').map(id => env.DB.prepare('INSERT OR IGNORE INTO media_refs (asset_id, ref) SELECT asset_id, ? FROM media_refs WHERE ref = ?')
      .bind(releaseRef, revisionRef(id, revs[id]))),
  ]);

  const deploy = await triggerDeploy(env, releaseId);
  await env.DB.prepare('UPDATE releases SET deploy_status = ?, deploy_detail = ? WHERE id = ?').bind(deploy.status, deploy.detail, releaseId).run();
  await audit(env, session.user.id, 'publish', `release ${releaseId}: ${deploy.status}`);
  return json({release: {id: releaseId, createdAt: t, note, deployStatus: deploy.status, deployDetail: deploy.detail}});
}

/* Ask Netlify to rebuild. Only a Netlify build hook URL is accepted, so a
   misconfigured secret cannot turn this into a request to anywhere else. */
export async function triggerDeploy(env, releaseId) {
  const hook = env.DEPLOY_HOOK_URL;
  if (!hook) {
    // Development: by design, no website is connected. Production: the hook
    // is missing by mistake, and the editor must not present this as done.
    return isDevelopment(env)
      ? {status: 'skipped', detail: 'Development environment: this publication is saved in the development CMS only. No website is connected, so aringleb.com did not change.'}
      : {status: 'failed', detail: 'The website rebuild is not configured, so aringleb.com did not change. Your changes are saved; please tell your administrator.'};
  }
  let url;
  try {
    url = new URL(hook);
  } catch {
    return {status: 'failed', detail: 'The deploy hook setting is not a valid address.'};
  }
  const allowed = url.protocol === 'https:' && url.hostname === 'api.netlify.com' && /^\/build_hooks\/[A-Za-z0-9]+$/.test(url.pathname);
  const localTest = env.ALLOW_TEST_DEPLOY_HOOK === 'true' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (!allowed && !localTest) return {status: 'failed', detail: 'The deploy hook must be a Netlify build hook (https://api.netlify.com/build_hooks/…).'};
  url.searchParams.set('trigger_title', `CMS release ${releaseId}`);
  try {
    // Workers' fetch supports only "follow" and "manual" redirects ("error"
    // throws before anything is sent). "manual" + the status check below
    // refuses a redirect, so the hook can never be bounced elsewhere.
    const res = await fetch(url, {method: 'POST', body: '{}', headers: {'Content-Type': 'application/json'}, redirect: 'manual', signal: AbortSignal.timeout(15000)});
    if (!res.ok) return {status: 'failed', detail: `Netlify answered ${res.status}. The content is safe; try publishing again in a minute.`};
    return {status: 'requested', detail: 'Netlify is rebuilding the website.'};
  } catch (err) {
    console.error('Deploy hook request failed:', err?.name, err?.message);
    return {status: 'failed', detail: 'Netlify could not be reached. The content is safe; try publishing again in a minute.'};
  }
}

/* Is the newest release live yet? Each build writes its release id into a
   <meta name="cms-release"> tag, which is read back from the public site. */
export async function publishStatus(request, env) {
  await requireSession(request, env);
  const last = await latestRelease(env);
  let live = null;
  if (env.SITE_URL) {
    try {
      const res = await fetch(env.SITE_URL, {headers: {'Cache-Control': 'no-cache'}, redirect: 'follow', signal: AbortSignal.timeout(8000), cf: {cacheTtl: 0}});
      const html = (await res.text()).slice(0, 200000);
      const m = /<meta[^>]+name="cms-release"[^>]+content="([^"]+)"/.exec(html) || /<meta[^>]+content="([^"]+)"[^>]+name="cms-release"/.exec(html);
      live = m ? m[1] : null;
    } catch { live = null; }
  }
  const month = new Date().toISOString().slice(0, 7);
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM releases WHERE deploy_status = 'requested' AND substr(created_at, 1, 7) = ?").bind(month).first();
  return json({
    release: last && {id: last.id, createdAt: last.created_at, deployStatus: last.deploy_status, deployDetail: last.deploy_detail},
    liveRelease: live,
    isLive: Boolean(last && live && String(last.id) === live),
    publishesThisMonth: count?.n ?? 0,
  });
}

/* Read by the website build. Published content is public by definition;
   drafts never leave the CMS. */
export async function publicRelease(request, env) {
  const last = await env.DB.prepare('SELECT id, data, created_at FROM releases ORDER BY id DESC LIMIT 1').first();
  if (!last) throw new HttpError(404, 'Nothing has been published yet.');
  // The stored content is already JSON (written by JSON.stringify at publish):
  // it is passed through as is, not parsed and serialized again.
  const head = JSON.stringify({release: {id: last.id, createdAt: last.created_at}});
  return new Response(`${head.slice(0, -1)},"docs":${last.data}}`, {
    headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'},
  });
}
