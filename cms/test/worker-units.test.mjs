/* Unit tests for the Worker's pure security code (no database needed). */
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseAuthData, derToRaw, verifySignature, unb64url} from '../worker/src/webauthn.mjs';
import {assetIdsIn} from '../worker/src/media.mjs';
import {sniff} from '../shared/image-meta.mjs';
import {createSoftPasskey} from './soft-authenticator.mjs';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

const site = resolve(import.meta.dirname, '../..');
const enc = new TextEncoder();

test('a real ES256 passkey signature verifies; a tampered one does not', async () => {
  const pk = await createSoftPasskey();
  const reg = await pk.register({rpId: 'aringleb.com', origin: 'https://aringleb.com', challenge: 'abc'});
  const spki = unb64url(reg.publicKey);
  for (const tamper of [false, true]) {
    const a = await pk.sign({rpId: 'aringleb.com', origin: 'https://aringleb.com', challenge: 'xyz', tamper});
    const authRaw = unb64url(a.authenticatorData);
    const client = unb64url(a.clientDataJSON);
    const signed = new Uint8Array([...authRaw, ...new Uint8Array(await crypto.subtle.digest('SHA-256', client))]);
    assert.equal(await verifySignature(-7, spki, signed, unb64url(a.signature)), !tamper);
  }
});

test('authenticator data is parsed strictly', async () => {
  const pk = await createSoftPasskey();
  const reg = await pk.register({rpId: 'aringleb.com', origin: 'https://aringleb.com', challenge: 'c'});
  const ad = parseAuthData(unb64url(reg.authenticatorData), {attested: true});
  assert.equal(ad.userPresent, true);
  assert.equal(ad.userVerified, true);
  assert.equal(Buffer.from(ad.credentialId).toString('base64url'), reg.id);
  assert.throws(() => parseAuthData(new Uint8Array(10)));
  assert.throws(() => parseAuthData(unb64url(reg.authenticatorData).slice(0, 40), {attested: true}));
  const noUv = parseAuthData(unb64url((await pk.sign({rpId: 'aringleb.com', origin: 'x', challenge: 'c', flags: 0x01})).authenticatorData));
  assert.equal(noUv.userVerified, false);
});

test('DER signatures convert to fixed-length r||s, malformed ones are refused', () => {
  const der = new Uint8Array([0x30, 0x08, 0x02, 0x02, 0x00, 0x81, 0x02, 0x02, 0x01, 0x02]);
  const raw = derToRaw(der);
  assert.equal(raw.length, 64);
  assert.equal(raw[31], 0x81);
  assert.equal(raw[63], 0x02);
  assert.throws(() => derToRaw(new Uint8Array([0x31, 0x00])));
});

test('base64url input is validated before decoding', () => {
  assert.throws(() => unb64url('not valid!'));
  assert.throws(() => unb64url(123));
  assert.deepEqual([...unb64url('AQID')], [1, 2, 3]);
});

test('the media reference index finds every uploaded file a document uses', () => {
  const a = '0123456789abcdef0123456789abcdef';
  const b = 'fedcba9876543210fedcba9876543210';
  const ids = assetIdsIn({x: {src: `/media/${a}-w800.webp`, asset: a}, y: [{video: {src: `/media/${b}.mp4`}}], z: {src: '/assets/img/x.webp'}});
  assert.deepEqual([...ids].sort(), [a, b].sort());
});

test('file type and size come from the first bytes of the file', async () => {
  const head = (await readFile(resolve(site, 'assets/img/DSC_4157.jpg'))).subarray(0, 256 * 1024);
  const s = sniff(head);
  assert.equal(s.type, 'image/jpeg');
  assert.ok(s.width > 1000 && s.height > 1000, 'dimensions are found within the first 256 KB');
  assert.equal(sniff(enc.encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
  assert.equal(sniff(enc.encode('<!doctype html><html>…</html>')), null);
});

test('publishing without a deploy hook: "development only" on the dev Worker, a failure anywhere else', async () => {
  const {triggerDeploy} = await import('../worker/src/content.mjs');
  const dev = await triggerDeploy({CMS_ENV: 'development'}, 7);
  assert.equal(dev.status, 'skipped');
  assert.match(dev.detail, /Development environment/);
  assert.match(dev.detail, /aringleb\.com did not change/);
  // Production with the hook missing by mistake must never look like success.
  const prod = await triggerDeploy({}, 7);
  assert.equal(prod.status, 'failed');
  assert.match(prod.detail, /did not change/);
  assert.equal((await triggerDeploy({CMS_ENV: 'production'}, 7)).status, 'failed');
});

test('production without a deploy hook refuses to publish, before writing anything', async () => {
  const {publish, assertCanPublish} = await import('../worker/src/content.mjs');
  assert.doesNotThrow(() => assertCanPublish({CMS_ENV: 'development'}));
  assert.doesNotThrow(() => assertCanPublish({DEPLOY_HOOK_URL: 'https://api.netlify.com/build_hooks/x'}));
  assert.throws(() => assertCanPublish({}), e => e.status === 503 && e.extra?.code === 'deploy_hook_missing');

  // A signed-in editor on a production Worker with no hook: the request is
  // authenticated (session, same origin, CSRF), then refused with 503, and
  // the only statement run is the session lookup (no release, no history).
  const sql = [];
  const csrf = 'c'.repeat(43);
  const DB = {prepare(q) {
    sql.push(q);
    const row = {token_hash: 'h', csrf, expires_at: Date.now() + 3600e3, last_seen: Date.now(), id: 1, email: 'editor@example.test', name: 'Editor', role: 'editor', disabled: 0};
    const st = {bind: () => st, first: async () => (/FROM sessions/.test(q) ? row : null), all: async () => ({results: []}), run: async () => ({})};
    return st;
  }, batch: async s => { sql.push('BATCH'); return s; }};
  const env = {DB, ALLOWED_ORIGINS: 'https://aringleb.com', SITE_URL: 'https://aringleb.com/'};
  const request = new Request('https://aringleb.com/api/publish', {method: 'POST', body: '{}', headers: {
    Origin: 'https://aringleb.com', Cookie: `__Host-aringleb_cms=${'t'.repeat(43)}`, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json'}});
  await assert.rejects(publish(request, env), e => e.status === 503 && /aringleb\.com did not change/.test(e.message));
  assert.deepEqual(sql.filter(q => !/FROM sessions/.test(q)), [], 'nothing but the session lookup ran');
});
