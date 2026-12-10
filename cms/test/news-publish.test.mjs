/* News and Publish on the real database schema: the Worker's own load, save
   and publish code, with node:sqlite standing in for D1 and the migrations
   applied as they are in production. A draft article is saved, but is never
   offered for publishing and cannot trigger a rebuild by itself. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile, readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {listDocs, saveDoc, publish} from '../worker/src/content.mjs';
import {sha256Hex} from '../worker/src/auth.mjs';
import {DOC_IDS} from '../shared/schema.mjs';
import {newsFingerprint, publicNews} from '../shared/news.mjs';

const cms = resolve(import.meta.dirname, '..');
const ORIGIN = 'https://aringleb.com';
const TOKEN = 't'.repeat(43);
const CSRF = 'c'.repeat(43);

/* The part of D1 the Worker uses, on node:sqlite. A batch is one transaction. */
function d1(db) {
  const statement = (sql, args = []) => ({
    sql, args,
    bind: (...a) => statement(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({results: db.prepare(sql).all(...args)}),
    run: async () => ({meta: {changes: db.prepare(sql).run(...args).changes}}),
  });
  return {
    prepare: sql => statement(sql),
    async batch(list) {
      db.exec('BEGIN');
      try {
        const out = list.map(s => ({meta: {changes: db.prepare(s.sql).run(...s.args).changes}}));
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

/* A CMS as production has it: the migrations, the imported content, and
   publication #1 from before News existed (it does not list News). */
async function cmsDatabase() {
  const db = new DatabaseSync(':memory:');
  const dir = resolve(cms, 'worker/migrations');
  for (const f of (await readdir(dir)).filter(f => f.endsWith('.sql')).sort()) db.exec(await readFile(resolve(dir, f), 'utf8'));
  const t = new Date(Date.now() - 3600e3).toISOString();
  const pages = DOC_IDS.filter(id => id !== 'news');
  const docs = {};
  for (const id of pages) {
    docs[id] = JSON.parse(await readFile(resolve(cms, `content/${id}.json`), 'utf8'));
    db.prepare('INSERT INTO documents (id, data, rev, updated_at) VALUES (?, ?, 1, ?)').run(id, JSON.stringify(docs[id]), t);
  }
  db.prepare("INSERT INTO releases (data, revs, created_at, deploy_status) VALUES (?, ?, ?, 'seed')")
    .run(JSON.stringify(docs), JSON.stringify(Object.fromEntries(pages.map(id => [id, 1]))), t);
  db.prepare("INSERT INTO users (id, email, name, role, password_hash, created_at) VALUES (1, 'editor@example.test', 'Editor', 'editor', 'x', ?)").run(t);
  db.prepare('INSERT INTO sessions (token_hash, user_id, csrf, created_at, expires_at, last_seen) VALUES (?, 1, ?, ?, ?, ?)')
    .run(await sha256Hex(TOKEN), CSRF, Date.now(), Date.now() + 3600e3, Date.now());
  return db;
}

const headers = {Origin: ORIGIN, Cookie: `__Host-aringleb_cms=${TOKEN}`, 'X-CSRF-Token': CSRF, 'Content-Type': 'application/json'};
const call = async (fn, method, path, body, ...args) => {
  try {
    const res = await fn(new Request(`${ORIGIN}${path}`, {method, headers, body: body && JSON.stringify(body)}), ...args);
    return {status: res.status, ...(await res.json())};
  } catch (err) {
    return {status: err.status, message: err.message};
  }
};

const ASSET = 'a'.repeat(32);
const cover = {src: `/media/${ASSET}-w1400.webp`, alt: 'Alexander Ringleb speaking to camera', width: 1400, height: 788, asset: ASSET,
  srcset: [[`/media/${ASSET}-w720.webp`, 720], [`/media/${ASSET}-w1400.webp`, 1400]]};
const VIDEO = 'b'.repeat(32);
const article = (key, over = {}) => ({_key: key, status: 'draft', title: 'Why Miami’s mid-tier restaurants are closing', slug: 'why-miamis-mid-tier-restaurants-are-closing',
  date: '2026-12-09', summary: 'Rising costs are squeezing mid-priced restaurants.', body: 'First paragraph.\n\nSecond paragraph.', cover,
  source: {url: 'https://www.instagram.com/reel/DAbcE2Etest1/', caption: 'Mid-tier restaurants are closing. #miami', video: {src: `/media/${VIDEO}.mp4`, asset: VIDEO}}, ...over});

test('draft articles are saved but never offered for publishing; articles on the website are', async () => {
  const db = await cmsDatabase();
  const env = {DB: d1(db), ALLOWED_ORIGINS: ORIGIN, CMS_ENV: 'development'};
  const docs = () => call(listDocs, 'GET', '/api/docs', null, env);
  const rev = id => db.prepare('SELECT rev FROM documents WHERE id = ?').get(id).rev;
  const save = (id, data) => call(saveDoc, 'PUT', `/api/docs/${id}`, {rev: rev(id), data}, env, id);
  const releases = () => db.prepare('SELECT COUNT(*) n FROM releases').get().n;

  assert.deepEqual((await docs()).changed, [], 'nothing to publish at the start');

  // A new draft article: saved, nothing to publish, Publish refuses.
  let saved = await save('news', {articles: [article('a1')]});
  assert.equal(saved.status, 200);
  assert.equal(saved.unpublished, false, 'a draft is not a change to the website');
  assert.deepEqual((await docs()).changed, []);
  let res = await call(publish, 'POST', '/api/publish', {}, env);
  assert.equal(res.status, 409);
  assert.match(res.message, /Draft articles are kept in the editor/);
  assert.equal(releases(), 1, 'no publication, so no rebuild');

  // "On the website": now there is something to publish.
  saved = await save('news', {articles: [article('a1', {status: 'live'}), article('a2', {title: 'Private draft', slug: 'private-draft'})]});
  assert.equal(saved.unpublished, true);
  assert.deepEqual((await docs()).changed, ['news']);
  res = await call(publish, 'POST', '/api/publish', {note: 'First article'}, env);
  assert.equal(res.status, 200, res.message);
  const release = db.prepare('SELECT data, news_public FROM releases ORDER BY id DESC LIMIT 1').get();
  const published = JSON.parse(release.data).news;
  assert.deepEqual(published.articles.map(a => a.title), ['Why Miami’s mid-tier restaurants are closing'], 'only the article on the website');
  assert.equal(published.articles[0].source.caption, '');
  assert.equal(published.articles[0].source.video, null);
  const stored = JSON.parse(db.prepare("SELECT data FROM documents WHERE id = 'news'").get().data);
  assert.equal(release.news_public, await sha256Hex(newsFingerprint(stored)));
  const copy = JSON.parse(db.prepare("SELECT data FROM revisions WHERE doc_id = 'news' AND kind = 'publish'").get().data);
  assert.equal(copy.articles.length, 2, 'History keeps the drafts, so a restore brings them back');
  assert.deepEqual((await docs()).changed, []);

  // Edits the website does not show: the caption, a draft, a new draft.
  const base = () => JSON.parse(db.prepare("SELECT data FROM documents WHERE id = 'news'").get().data);
  let next = base();
  next.articles[0].source.caption = 'An edited caption.';
  next.articles[1].body = 'The draft grows.';
  next.articles.push(article('a3', {title: 'Another draft', slug: 'another-draft'}));
  saved = await save('news', next);
  assert.equal(saved.unpublished, false);
  assert.deepEqual((await docs()).changed, []);
  assert.equal((await call(publish, 'POST', '/api/publish', {}, env)).status, 409);

  // An edit to the article on the website counts, and undoing it does too.
  next = base();
  next.articles[0].title = 'A sharper title';
  assert.equal((await save('news', next)).unpublished, true);
  assert.deepEqual((await docs()).changed, ['news']);
  next = base();
  next.articles[0].title = 'Why Miami’s mid-tier restaurants are closing';
  assert.equal((await save('news', next)).unpublished, false, 'back to what the website shows');
  assert.deepEqual((await docs()).changed, []);

  // Another page changes: that is published; News stays what it was.
  const contact = JSON.parse(db.prepare("SELECT data FROM documents WHERE id = 'contact'").get().data);
  contact.seo.title = 'Contact Alexander Ringleb';
  assert.equal((await save('contact', contact)).status, 200);
  assert.deepEqual((await docs()).changed, ['contact']);
  res = await call(publish, 'POST', '/api/publish', {}, env);
  assert.equal(res.status, 200, res.message);
  const last = db.prepare('SELECT data, news_public FROM releases ORDER BY id DESC LIMIT 1').get();
  assert.equal(last.news_public, release.news_public, 'the website’s News is unchanged');
  assert.deepEqual(JSON.parse(last.data).news, published);
  assert.deepEqual((await docs()).changed, []);

  // Taking the article off the website is a change to publish.
  next = base();
  next.articles[0].status = 'draft';
  assert.equal((await save('news', next)).unpublished, true);
  res = await call(publish, 'POST', '/api/publish', {}, env);
  assert.equal(res.status, 200, res.message);
  assert.deepEqual(JSON.parse(db.prepare('SELECT data FROM releases ORDER BY id DESC LIMIT 1').get().data).news, {articles: []});
  assert.deepEqual((await docs()).changed, []);
});

test('the fingerprint changes with every field the website shows, and only with those', () => {
  const live = article('k1', {status: 'live'});
  const fp = a => newsFingerprint({articles: [a]});
  const base = fp(live);
  // Every field the published form keeps is covered: a new public field
  // fails here until the fingerprint includes it.
  assert.deepEqual(Object.keys(publicNews({articles: [live]}).articles[0]),
    ['_key', 'status', 'title', 'slug', 'date', 'summary', 'body', 'cover', 'source']);
  const changes = {
    _key: {_key: 'k2'}, title: {title: 'Another title'}, slug: {slug: 'another-address'}, date: {date: '2026-12-10'},
    summary: {summary: 'Another summary.'}, body: {body: 'Another text.'}, cover: {cover: {...cover, alt: 'Another description'}},
    url: {source: {...live.source, url: 'https://www.instagram.com/p/DXyz12345/'}},
  };
  for (const [name, over] of Object.entries(changes)) assert.notEqual(fp({...live, ...over}), base, name);
  for (const over of [{source: {...live.source, caption: 'Another caption'}}, {source: {...live.source, video: null}}]) assert.equal(fp({...live, ...over}), base);
  assert.equal(fp({...live, status: 'draft'}), '', 'drafts are not on the website');
  assert.equal(newsFingerprint({articles: [live, article('k9', {title: 'Draft', slug: 'draft'})]}), base);
});
