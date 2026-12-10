#!/usr/bin/env node
/* CPU cost of the Worker's request paths, measured with the same functions
   the Worker runs (Node uses the same V8 engine; workerd uses BoringSSL for
   WebCrypto as Node does). Database and storage calls are I/O and do not
   count toward the Workers CPU limit, so they are left out here.
   Limit to compare with: Workers Free, 10 ms CPU per request. */

import {readFile} from 'node:fs/promises';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateDoc} from '../shared/validate.mjs';
import {DOC_IDS, MAX_ARTICLES} from '../shared/schema.mjs';
import {publicNews, newsFingerprint} from '../shared/news.mjs';
import {sniff} from '../shared/image-meta.mjs';
import {parseAuthData, verifySignature, unb64url} from '../worker/src/webauthn.mjs';
import {assetIdsIn} from '../worker/src/media.mjs';
import {sha256Hex, hashPassword} from '../worker/src/auth.mjs';
import {createSoftPasskey} from '../test/soft-authenticator.mjs';

const cms = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const site = resolve(cms, '..');
const enc = new TextEncoder();
const rows = [];

/* Average CPU time per run: user CPU of the whole process (all threads, so
   WebCrypto's worker threads count), over many runs, divided by the count.
   Not wall time — the Workers limit counts CPU, and wall time on a busy or
   swapping machine is meaningless — and not per run, because Windows only
   updates CPU counters every 15.6 ms. */
async function bench(label, fn, n = 200) {
  for (let i = 0; i < 5; i++) await fn();
  const c = process.cpuUsage();
  for (let i = 0; i < n; i++) await fn();
  const d = process.cpuUsage(c);
  rows.push([label, d.user / 1000 / n, n]);
}

const docs = {};
for (const id of DOC_IDS) docs[id] = JSON.parse(await readFile(resolve(cms, 'content', `${id}.json`), 'utf8'));
const homeJson = JSON.stringify(docs.home);

// Passkey sign-in: everything the Worker computes for one sign-in.
const pk = await createSoftPasskey();
const reg = await pk.register({rpId: 'aringleb.com', origin: 'https://aringleb.com', challenge: 'c'});
const spki = unb64url(reg.publicKey);
const assertion = await pk.sign({rpId: 'aringleb.com', origin: 'https://aringleb.com', challenge: 'c'});
await bench('Sign-in with passkey (verify signature)', async () => {
  const client = unb64url(assertion.clientDataJSON);
  JSON.parse(new TextDecoder().decode(client));
  const auth = unb64url(assertion.authenticatorData);
  parseAuthData(auth);
  await crypto.subtle.digest('SHA-256', enc.encode('aringleb.com'));
  const signed = new Uint8Array([...auth, ...new Uint8Array(await crypto.subtle.digest('SHA-256', client))]);
  if (!(await verifySignature(-7, spki, signed, unb64url(assertion.signature)))) throw new Error('verify');
  await sha256Hex('session-token-for-cookie');
});
await bench('Every API request: session cookie check', () => sha256Hex('x'.repeat(43)));
await bench('Autosave of the Home page (validate + index)', () => {
  const data = JSON.parse(homeJson);
  const {value} = validateDoc('home', data, {mode: 'draft'});
  JSON.stringify(value);
  assetIdsIn(value);
});
// News: the heaviest documents an autosave or a publication can carry. Every
// article is on the website (so checked strictly, and all of it compared with
// what is published) and every field is at its limit (title 140, summary 300,
// text 10,000, caption 2,200, cover description 300, address 80 characters),
// at 25 articles and at the cap; then typical articles, for ordinary use.
const words = n => 'Miami restaurant costs keep rising for their owners. '.repeat(Math.ceil(n / 50)).slice(0, n);
const media = c => `/media/${c.repeat(32)}`;
const fullArticle = i => ({_key: `article-${i}`, status: 'live',
  title: 'Miami’s dining squeeze: why mid-tier restaurants are closing, and what comes next for the city. '.repeat(2).slice(0, 140),
  slug: `${'m'.repeat(79 - String(i).length)}-${i}`, date: '2026-12-09',
  summary: words(300), body: Array.from({length: 10}, () => words(998)).join('\n\n'),
  cover: {src: `${media('a')}-w1400.webp`, alt: words(300), width: 1400, height: 788, srcset: [[`${media('a')}-w720.webp`, 720], [`${media('a')}-w1400.webp`, 1400]], asset: 'a'.repeat(32)},
  source: {url: 'https://www.instagram.com/reel/DAbc123xyz/', caption: words(2200), video: {src: `${media('b')}.mp4`, asset: 'b'.repeat(32)}}});
const typicalArticle = i => {
  const a = fullArticle(i);
  return {...a, title: 'Why Miami’s mid-tier restaurants are closing', slug: `why-miamis-mid-tier-restaurants-are-closing-${i}`, summary: words(200),
    body: Array.from({length: 5}, () => words(500)).join('\n\n'), cover: {...a.cover, alt: 'Alexander Ringleb speaking to camera'}, source: {...a.source, caption: words(800)}};
};
const newsCase = (label, make, n) => {
  const json = JSON.stringify({articles: Array.from({length: n}, (_, i) => make(i))});
  // A valid document: an invalid one could be cheaper to check.
  const {errors} = validateDoc('news', JSON.parse(json), {mode: 'publish'});
  if (errors.length) throw new Error(`${label}: ${errors[0].path} ${errors[0].message}`);
  return {label: `${label}, ${Math.round(json.length / 1024)} KB`, json};
};
const newsCases = [
  newsCase('25 articles, every field at its limit', fullArticle, 25),
  newsCase(`${MAX_ARTICLES} articles, every field at its limit`, fullArticle, MAX_ARTICLES),
  newsCase(`${MAX_ARTICLES} typical articles (~400 words)`, typicalArticle, MAX_ARTICLES),
];
for (const {label, json} of newsCases) {
  await bench(`Autosave of News: ${label}`, () => {
    const {value} = validateDoc('news', JSON.parse(json), {mode: 'draft'});
    JSON.stringify(value);
    assetIdsIn(value);
    return sha256Hex(newsFingerprint(value)); // "is there anything to publish?"
  });
}
await bench('Publish (validate every document + snapshot + index)', () => {
  const snapshot = {};
  for (const id of DOC_IDS) snapshot[id] = validateDoc(id, docs[id], {mode: 'publish'}).value;
  JSON.stringify(snapshot);
  assetIdsIn(snapshot);
});
// Publishing News as above (publish in worker/src/content.mjs, step by
// step): the usual case, only News changed (the other pages are taken as
// published, from history: their text, not parsed), and the heaviest, every
// page changed at once.
const publishedJson = Object.fromEntries(DOC_IDS.map(id => [id, JSON.stringify(docs[id])]));
for (const [when, changed] of [['only News changed', ['news']], ['every page changed', DOC_IDS]]) {
  for (const {label, json} of newsCases) {
    await bench(`Publish, ${when}, News: ${label}`, async () => {
      const news = JSON.parse(json);
      const hash = sha256Hex(newsFingerprint(news));
      const pageJson = {...publishedJson};
      const values = {};
      for (const id of changed) {
        const {value} = validateDoc(id, id === 'news' ? news : docs[id], {mode: 'publish'});
        pageJson[id] = JSON.stringify(value);
        assetIdsIn(value);
        values[id] = value;
      }
      const website = publicNews(values.news);
      const releaseDoc = {...pageJson, news: JSON.stringify(website)};
      `{${DOC_IDS.map(id => `${JSON.stringify(id)}:${releaseDoc[id]}`).join(',')}}`;
      assetIdsIn(website);
      await hash;
    }, 100);
  }
}
const original = await readFile(resolve(site, 'assets/img/DSC_4157.jpg'));
await bench('Upload: check the first 256 KB of a 21 MB photo', () => {
  const head = new Uint8Array(original.buffer, original.byteOffset, 256 * 1024).slice();
  if (sniff(head)?.type !== 'image/jpeg') throw new Error('sniff');
});
const variant = await readFile(resolve(site, 'assets/img/DSC_4157-2000.webp'));
await bench('Upload: check one resized version (270 KB)', () => {
  const copy = new Uint8Array(variant).slice();
  if (!sniff(copy)?.width) throw new Error('sniff');
});
await bench('"Is this file used?" (now an index lookup; CPU part)', () => assetIdsIn(docs.home));

// Before, for comparison.
rows.push(['— before the fixes —', null, null]);
await bench('Before: password sign-in (PBKDF2, 100 000 iterations)', () => hashPassword('Temporary-Local-Pass-2026'), 20);
await bench('Before: SHA-256 of the whole 21 MB original', () => crypto.subtle.digest('SHA-256', original), 20);
await bench('Before: scan of 100 publications + 200 versions', () => { for (let i = 0; i < 300; i++) JSON.parse(JSON.stringify(docs)); }, 5);

console.log('\nAverage CPU time per request path (ms; Workers Free limit = 10 ms)\n');
console.log(`${'Operation'.padEnd(84)} ${'CPU ms'.padStart(8)} ${'runs'.padStart(6)}  verdict`);
for (const [label, ms, n] of rows) {
  if (ms == null) { console.log(`\n${label}`); continue; }
  const verdict = ms < 5 ? 'fits (under half the limit)' : ms < 10 ? 'fits' : 'over the limit';
  console.log(`${label.padEnd(84)} ${ms.toFixed(2).padStart(8)} ${String(n).padStart(6)}  ${verdict}`);
}
