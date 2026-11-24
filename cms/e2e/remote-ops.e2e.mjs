/* Group "remote-ops": history and CPU on the development Worker on
   Cloudflare. Run with: node scripts/dev-remote.mjs ops (it creates the
   TEST identity's invite and records Cloudflare's CPU time per request
   with `wrangler tail`).

   1. Restoring an earlier publication brings its images back: a photo that
      only an old publication still uses cannot be deleted, and after the
      restore it is served again.
   2. The operations that measured closest to the Workers Free limit (save,
      sign-in, publish, restore, upload commit) are repeated, so the CPU
      figures are a distribution rather than one sample.

   Leaves the Home page as it found it (published again at the end). */

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {createSoftPasskey} from '../test/soft-authenticator.mjs';
import {sniff} from '../shared/image-meta.mjs';
import {readInvite} from './env.mjs';

const W = process.env.CMS_E2E_WORKER;
if (!W || !/^https:\/\/aringleb-cms-dev\.[a-z0-9-]+\.workers\.dev$/.test(W)) throw new Error('CMS_E2E_WORKER must be the development Worker (run through scripts/dev-remote.mjs ops).');
const RP_ID = new URL(W).hostname;
const SITE = resolve(import.meta.dirname, '../..');
const sha = buf => createHash('sha256').update(buf).digest('hex');

function client() {
  let cookie = '';
  let csrf = '';
  return async (path, {method = 'GET', json} = {}) => {
    const h = {Origin: W};
    if (cookie) h.Cookie = cookie;
    if (method !== 'GET' && csrf) h['X-CSRF-Token'] = csrf;
    if (json !== undefined) h['Content-Type'] = 'application/json';
    const res = await fetch(`${W}${path}`, {method, headers: h, body: json !== undefined ? JSON.stringify(json) : undefined});
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (data.csrf) csrf = data.csrf;
    return {status: res.status, data};
  };
}

const pk = await createSoftPasskey();
let call = client();

async function signIn() {
  const c = client();
  const o = await c('/api/auth/passkey/login/options', {method: 'POST', json: {}});
  const credential = await pk.sign({rpId: RP_ID, origin: W, challenge: o.data.publicKey.challenge});
  const r = await c('/api/auth/passkey/login', {method: 'POST', json: {challengeId: o.data.challengeId, credential}});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return c;
}

const docs = async () => (await call('/api/docs')).data;
async function saveDoc(id, mutate) {
  const all = await docs();
  const data = structuredClone(all.docs[id].data);
  mutate(data);
  const r = await call(`/api/docs/${id}`, {method: 'PUT', json: {rev: all.docs[id].rev, data}});
  assert.equal(r.status, 200, JSON.stringify(r.data));
}
const saveHome = mutate => saveDoc('home', mutate);
const publicRelease = async () => (await fetch(`${W}/api/public/release`)).json();
async function publish(note) {
  const r = await call('/api/publish', {method: 'POST', json: {note}});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.release;
}

let originalAbout;
let photo;
let releaseWithPhoto;

test('sign in with a fresh passkey (test identity)', async () => {
  const o = await call('/api/auth/passkey/register/options', {method: 'POST', json: {token: await readInvite('ops@example.test')}});
  assert.equal(o.status, 200, JSON.stringify(o.data));
  const cred = await pk.register({rpId: RP_ID, origin: W, challenge: o.data.publicKey.challenge});
  const r = await call('/api/auth/passkey/register', {method: 'POST', json: {token: await readInvite('ops@example.test'), challengeId: o.data.challengeId, credential: cred, label: 'Ops test'}});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  originalAbout = (await docs()).docs.home.data.about.image;
});

test('upload a photo and publish it on the Home page', async () => {
  const file = resolve(SITE, 'assets/img/social-1.jpg');
  const buf = await readFile(file);
  const {width, height} = sniff(buf);
  const begin = await call('/api/media/uploads', {method: 'POST', json: {
    kind: 'image', filename: 'social-1.jpg',
    original: {size: buf.length, type: 'image/jpeg', sha256: sha(buf)},
    variants: [{width, height, size: buf.length, type: 'image/jpeg', sha256: sha(buf)}],
  }});
  assert.equal(begin.status, 200, JSON.stringify(begin.data));
  if (begin.data.duplicate) {
    photo = begin.data.asset;
  } else {
    for (const part of ['original', `w${width}`]) {
      const res = await fetch(`${begin.data.uploadBase}/api/media/uploads/${begin.data.id}/${part}`, {method: 'PUT', body: buf, headers: {Authorization: `Bearer ${begin.data.token}`, 'Content-Type': 'application/octet-stream', Origin: W}});
      assert.equal(res.status, 200, `${part}: ${await res.text()}`);
    }
    const commit = await call(`/api/media/uploads/${begin.data.id}/commit`, {method: 'POST', json: {}});
    assert.equal(commit.status, 201, JSON.stringify(commit.data));
    photo = commit.data.asset;
  }
  const v = photo.variants.at(-1);
  await saveHome(d => { d.about.image = {src: v.url, alt: 'Ops test photo', width: v.width, height: v.height, srcset: photo.variants.map(x => [x.url, x.width]), asset: photo.id}; });
  releaseWithPhoto = await publish('ops test: photo');
  assert.ok(releaseWithPhoto.id > 0);
});

test('replace it and publish: the photo is now used only by the earlier publication, and cannot be deleted', async () => {
  await saveHome(d => { d.about.image = originalAbout; });
  await publish('ops test: photo replaced');
  const del = await call(`/api/media/${photo.id}`, {method: 'DELETE'});
  assert.equal(del.status, 409, `delete must be refused while publication #${releaseWithPhoto.id} uses it: ${JSON.stringify(del.data)}`);
  const media = (await call('/api/media')).data.assets.find(a => a.id === photo.id);
  assert.ok(media.usedIn.includes('publication'), `listed as used by a publication: ${media.usedIn}`);
  assert.ok(!media.usedIn.includes('draft:home'), 'no longer used by the Home draft');
});

test('restore the earlier publication: the photo is back in the draft and served', async () => {
  const r = await call(`/api/releases/${releaseWithPhoto.id}/restore`, {method: 'POST', json: {docs: ['home']}});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const about = (await docs()).docs.home.data.about.image;
  assert.equal(about.asset, photo.id);
  for (const v of photo.variants) {
    const res = await fetch(`${W}${v.url}`, {method: 'HEAD'});
    assert.equal(res.status, 200, `${v.url} is served`);
  }
});

test('CPU sample: the near-limit operations, repeated', async () => {
  for (let i = 0; i < 5; i++) call = await signIn();
  for (let i = 0; i < 12; i++) await saveHome(d => { d.seo.description = `${d.seo.description.replace(/ \[ops \d+\]$/, '')} [ops ${i}]`; });
  for (let i = 0; i < 5; i++) assert.equal((await call('/api/docs')).status, 200);
  for (let i = 0; i < 4; i++) {
    // Publishing needs a change; nothing changed is refused (409), correctly.
    await saveHome(d => { d.seo.description = `${d.seo.description.replace(/ \[ops \d+\]$/, '')} [ops ${100 + i}]`; });
    await publish(`ops test: cpu sample ${i}`);
  }
  for (let i = 0; i < 3; i++) assert.equal((await call(`/api/releases/${releaseWithPhoto.id}/restore`, {method: 'POST', json: {}})).status, 200);
});

test('restoring a whole publication brings back every page that changed, in one request', async () => {
  const before = await publicRelease();
  await saveDoc('home', d => { d.seo.description += ' [restore-all]'; });
  await saveDoc('press', d => { d.seo.description += ' [restore-all]'; });
  const r = await call(`/api/releases/${before.release.id}/restore`, {method: 'POST', json: {}});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([...r.data.restored].sort(), ['home', 'press'], 'only the pages that differ are rewritten');
  const now = (await docs()).docs;
  assert.doesNotMatch(now.home.data.seo.description, /restore-all/);
  assert.doesNotMatch(now.press.data.seo.description, /restore-all/);
});

test('publishing one changed page: the other pages are published byte for byte as before', async () => {
  const before = await publicRelease();
  await saveHome(d => { d.seo.description = `${d.seo.description.replace(/ [ops d+]$/, '')} [ops 900]`; });
  await publish('ops test: one page changed');
  const after = await publicRelease();
  assert.ok(after.release.id > before.release.id);
  for (const id of Object.keys(before.docs)) {
    if (id === 'home') assert.notDeepEqual(after.docs.home, before.docs.home);
    else assert.equal(JSON.stringify(after.docs[id]), JSON.stringify(before.docs[id]), `${id} unchanged`);
  }
});

test('leave Home as it was, published', async () => {
  await saveHome(d => {
    d.about.image = originalAbout;
    d.seo.description = d.seo.description.replace(/ \[ops \d+\]$/, '');
  });
  await publish('ops test: back to the previous Home');
  assert.equal((await docs()).docs.home.data.about.image.src, originalAbout.src);
});
