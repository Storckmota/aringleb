/* Group "remote-admin": the editor served by the development Worker itself
   (https://aringleb-cms-dev…workers.dev/admin/), in a real browser, against
   the real D1 and R2 on Cloudflare. Run with: node scripts/dev-remote.mjs ui
   (it creates the one-time invite for a TEST identity first).

   Same origin for editor, API and uploads, so this checks what the local
   groups cannot: the Worker's own static hosting, its CSP and cookies on
   https, passkeys bound to the workers.dev host, and publishing with no
   build hook (dev saves the publication and rebuilds nothing). */

import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {readFile, writeFile, mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {launch, trackedPage, canvasFrame, shot, ARTIFACTS} from './browser.mjs';
import {readInvite} from './env.mjs';

const W = process.env.CMS_E2E_WORKER;
if (!W || !/^https:\/\/aringleb-cms-dev\.[a-z0-9-]+\.workers\.dev$/.test(W)) throw new Error('CMS_E2E_WORKER must be the development Worker (run through scripts/dev-remote.mjs ui).');
const SITE = resolve(import.meta.dirname, '../..');
const EMAIL = 'admin-ui@example.test';
const HEADLINE = `Remote admin test ${new Date().toISOString().slice(0, 16)}`;

let browser;
let context;
let page;
let cdp;
let authenticatorId;

before(async () => {
  browser = await launch();
  context = await browser.newContext({viewport: {width: 1440, height: 900}});
  page = await trackedPage(context);
  // A fresh platform authenticator (like Windows Hello), not shared with the
  // local test groups' stored credentials.
  cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  ({authenticatorId} = await cdp.send('WebAuthn.addVirtualAuthenticator', {options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  }}));
});
after(async () => { await browser?.close(); });

const shotR = name => shot(page, `remote-${name}`);

test('the Worker serves its editor with a strict CSP, and no content without a session', async () => {
  const res = await fetch(`${W}/admin/`);
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-eval/);
  assert.equal((await fetch(`${W}/api/docs`)).status, 401);
  await page.goto(`${W}/admin/`);
  await page.getByRole('button', {name: 'Sign in', exact: true}).waitFor();
  assert.equal(await page.locator('.sidenav').count(), 0);
});

test('the test editor opens the invite link and creates a passkey', async () => {
  const token = await readInvite(EMAIL);
  await page.goto(`${W}/admin/#/invite/${token}`);
  await page.getByRole('button', {name: 'Create my passkey'}).click();
  await page.locator('.sidenav').waitFor({timeout: 30000});
  assert.match(await page.locator('.nav-foot').textContent(), /Admin UI Test/);
  const session = (await context.cookies(W)).find(c => c.name === '__Host-aringleb_cms');
  assert.ok(session, 'session cookie on the Worker origin');
  assert.equal(session.secure, true);
  assert.equal(session.httpOnly, true);
  assert.equal(session.sameSite, 'Strict');
  await shotR('01-signed-in');
});

test('sign out, then back in with the passkey', async () => {
  await page.getByRole('button', {name: 'Sign out'}).click();
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.locator('.sidenav').waitFor({timeout: 30000});
});

test('edit the Home headline in place; it autosaves to D1', async () => {
  const line = canvasFrame(page).locator('.line-in').first();
  await line.waitFor({timeout: 60000});
  await line.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type(HEADLINE);
  await page.locator('.status', {hasText: 'Draft saved'}).waitFor({timeout: 30000});
  // Read it back through the API with the same session: it is stored.
  const all = await page.evaluate(async () => (await fetch('/api/docs', {credentials: 'same-origin'})).json());
  assert.ok(JSON.stringify(all.docs.home).includes(HEADLINE), 'the draft in D1 has the new headline');
  assert.ok(all.changed.includes('home'), 'Home is marked as changed since the last publication');
  await shotR('02-headline');
});

test('replace the About photo with a 21 MB camera file (resized in the browser, stored in R2)', async () => {
  const img = canvasFrame(page).locator('.about-shot img');
  await img.scrollIntoViewIfNeeded();
  await img.click();
  const dlg = page.locator('dialog.dlg');
  // A copy new on every run (bytes after the JPEG end marker), so the
  // upload really happens instead of matching a file kept from earlier runs.
  const copy = join(await mkdtemp(join(tmpdir(), 'aringleb-e2e-')), 'DSC_4157.jpg');
  await writeFile(copy, Buffer.concat([await readFile(resolve(SITE, 'assets/img/DSC_4157.jpg')), randomBytes(16)]));
  await dlg.locator('input[type=file]').setInputFiles(copy);
  await dlg.locator('.pick-status').filter({hasText: /Uploaded|already|could not|Please|too|not/}).waitFor({timeout: 240000});
  assert.match(await dlg.locator('.pick-status').textContent(), /Uploaded|already/);
  await dlg.getByLabel('Describe the photo (alt text)').fill('Alexander Ringleb, uploaded by the remote admin test');
  await dlg.getByRole('button', {name: 'Use this image'}).click();
  await page.locator('.status', {hasText: 'Draft saved'}).waitFor({timeout: 30000});
  const photo = canvasFrame(page).locator('.about-shot img');
  assert.match(await photo.getAttribute('src'), /^\/media\/[a-f0-9]{32}-w\d+\.(webp|jpg)$/);
  assert.ok(await photo.evaluate(i => new Promise(r => (i.complete ? r(i.naturalWidth > 0) : (i.onload = () => r(true), i.onerror = () => r(false))))), 'the photo is displayed from R2');
  await shotR('03-photo');
});

test('every screen says this is development, not connected to aringleb.com', async () => {
  assert.equal(await page.locator('.topbar .env-pill').textContent(), 'Development');
  assert.match(await page.locator('.sidenav .env-note').textContent(), /not connected to aringleb\.com/);
});

test('publish: saved in the development CMS only, and it says the website did not change', async () => {
  await page.locator('.btn--publish').click();
  const dlg = page.locator('dialog.dlg');
  await dlg.locator('h2', {hasText: 'Publish in development'}).waitFor();
  assert.match(await dlg.innerText(), /website does not change/);
  await dlg.getByRole('button', {name: 'Publish now'}).click();
  await page.locator('dialog.dlg h2', {hasText: 'Saved in development — website not changed'}).waitFor({timeout: 60000});
  assert.match(await page.locator('dialog.dlg').innerText(), /aringleb\.com did not change/);
  await shotR('04-published');
  await page.locator('dialog.dlg').getByRole('button', {name: 'Close'}).first().click();
  assert.match(await page.locator('.status').textContent(), /development only/);
});

test('History lists the new publication as development only', async () => {
  await page.locator('.nav-link', {hasText: 'History'}).click();
  await page.getByText('Development only — website not changed').first().waitFor({timeout: 30000});
  await shotR('05-history');
});

test('the editor works on a phone', async () => {
  const phone = await browser.newContext({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true});
  const m = await trackedPage(phone);
  await m.goto(`${W}/admin/`);
  await m.getByRole('button', {name: 'Sign in', exact: true}).waitFor();
  assert.match(await m.locator('.login-card .env-note').textContent(), /not connected to aringleb\.com/, 'the sign-in screen says it is development');
  assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no horizontal scroll on the sign-in screen');
  await m.screenshot({path: resolve(ARTIFACTS, 'remote-06-phone.png')});
  await phone.close();
});

test('no console errors or CSP violations during the session', async () => {
  const problems = page.problems.filter(p => !/status of 401/.test(p));
  await writeFile(resolve(ARTIFACTS, 'remote-admin-console.txt'), problems.join('\n'));
  assert.deepEqual(problems, []);
});
