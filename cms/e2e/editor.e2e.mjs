/* Group "editor": the client's first session, in a real browser, on the
   production topology (editor served by "Netlify", API proxied, uploads
   straight to the Worker). Run with: npm run test:e2e -- editor */

import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {launch, trackedPage, virtualAuthenticator, canvasFrame, shot, ARTIFACTS} from './browser.mjs';
import {startNetlify, stopNetlify, PANEL, SITE} from './netlify-local.mjs';
import {readInvite} from './env.mjs';

export const NEW_HEADLINE = 'Built in hospitality, end to end.';
let browser;
let context;
let page;
let auth;

before(async () => {
  await startNetlify({build: true});
  browser = await launch();
  context = await browser.newContext({viewport: {width: 1440, height: 900}});
  page = await trackedPage(context);
  auth = await virtualAuthenticator(page);
});
after(async () => {
  await browser?.close();
  stopNetlify();
});

test('the editor is protected: no session, no content; the panel carries a strict CSP', async () => {
  const res = await fetch(`${PANEL}/admin/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy') || '', /script-src 'self'/);
  assert.match(res.headers.get('content-security-policy') || '', /connect-src 'self' http:\/\/localhost:8787/);
  assert.equal((await fetch(`${PANEL}/api/docs`)).status, 401, 'the API through the Netlify proxy needs a session');
  await page.goto(`${PANEL}/admin/`);
  await page.getByRole('button', {name: 'Sign in', exact: true}).waitFor();
  assert.equal(await page.locator('.sidenav').count(), 0);
});

test('a new editor opens the invite link and creates a passkey; they are signed in', async () => {
  const token = await readInvite('editor@example.test');
  await page.goto(`${PANEL}/admin/#/invite/${token}`);
  await shot(page, 'ed-00-invite');
  await page.getByRole('button', {name: 'Create my passkey'}).click();
  await page.locator('.sidenav').waitFor({timeout: 30000});
  assert.match(await page.locator('.nav-foot').textContent(), /Test Editor/);
  assert.equal(await auth.save(), 1, 'one passkey stored on the device');
  const cookies = await context.cookies(PANEL);
  const session = cookies.find(c => c.name === '__Host-aringleb_cms');
  assert.ok(session, 'session cookie set on the editor origin through the proxy');
  assert.equal(session.httpOnly, true);
  assert.equal(session.sameSite, 'Strict');
});

test('signing out and back in with the passkey', async () => {
  await page.getByRole('button', {name: 'Sign out'}).click();
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.locator('.sidenav').waitFor({timeout: 30000});
  await auth.save(); // the signature counter moved on
  // The editor opens on "Create an Article"; the pages are one click away.
  await page.locator('.screen-head h1', {hasText: 'Create an Article'}).waitFor({timeout: 30000});
  await page.locator('.nav-link', {hasText: 'Home'}).click();
});

test('edit the Home headline in place; it autosaves', async () => {
  const line = canvasFrame(page).locator('.line-in').first();
  await line.waitFor({timeout: 60000});
  await line.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type(NEW_HEADLINE);
  await page.locator('.status', {hasText: 'Draft saved'}).waitFor({timeout: 20000});
  assert.equal((await line.textContent()).trim(), NEW_HEADLINE);
  await shot(page, 'ed-01-headline');
});

test('replace the About photo with a 21 MB camera file', async () => {
  const img = canvasFrame(page).locator('.about-shot img');
  await img.scrollIntoViewIfNeeded();
  await img.click();
  const dlg = page.locator('dialog.dlg');
  await dlg.locator('input[type=file]').setInputFiles(resolve(SITE, 'assets/img/DSC_4157.jpg'));
  await dlg.locator('.pick-status').filter({hasText: /Uploaded|could not|Please|too|not/}).waitFor({timeout: 180000});
  assert.match(await dlg.locator('.pick-status').textContent(), /Uploaded/);
  await dlg.getByLabel('Describe the photo (alt text)').fill('Alexander Ringleb, uploaded in the end-to-end test');
  await dlg.getByRole('button', {name: 'Use this image'}).click();
  await page.locator('.status', {hasText: 'Draft saved'}).waitFor({timeout: 20000});
  const src = await canvasFrame(page).locator('.about-shot img').getAttribute('src');
  assert.match(src, /^\/media\/[a-f0-9]{32}-w\d+\.(webp|jpg)$/);
  assert.ok(await canvasFrame(page).locator('.about-shot img').evaluate(i => new Promise(r => (i.complete ? r(i.naturalWidth > 0) : (i.onload = () => r(true), i.onerror = () => r(false))))), 'the new photo is displayed (draft media served through the proxy)');
  await shot(page, 'ed-02-photo');
});

test('edit the menu and the footer in place', async () => {
  const frame = canvasFrame(page);
  await frame.locator('.site-nav a', {hasText: 'Press'}).click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('Press & Media');
  const footer = frame.locator('.footer-line');
  await footer.scrollIntoViewIfNeeded();
  await footer.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('Miami · Hospitality · 40+ Years · Tested');
  await page.locator('.status', {hasText: 'Draft saved'}).waitFor({timeout: 20000});
});

test('SEO: change the Home description in the side panel', async () => {
  await page.locator('.top-tools').getByRole('button', {name: 'SEO'}).click();
  const desc = page.locator('.inspector').getByLabel('Google description');
  await desc.fill('Alexander Ringleb, Miami hospitality operator. Description edited by the end-to-end test.');
  await page.locator('.status', {hasText: 'Draft saved'}).waitFor({timeout: 20000});
});

test('Press: add a coverage card with its own image; an unsafe link is refused', async () => {
  await page.locator('.nav-link', {hasText: 'Press'}).click();
  const frame = canvasFrame(page);
  const more = frame.locator('.press-index--more > .press-item');
  await more.first().waitFor({timeout: 60000});
  assert.equal(await more.count(), 3);
  await more.first().hover();
  await frame.getByRole('button', {name: 'Add coverage after this one'}).click();
  await page.locator('.inspector .side-title', {hasText: 'Coverage 2 of 4'}).waitFor({timeout: 20000});
  const side = page.locator('.inspector');
  await side.getByLabel('Outlet name').fill('E2E Gazette');
  await side.getByLabel('Label above the outlet (e.g. Feature)').fill('Feature');
  await side.getByLabel('Description').fill('A feature written by the automated acceptance test.');
  const link = side.getByLabel('Link to the article');
  await link.fill('javascript:alert(1)');
  await side.locator('.field-error', {hasText: 'not a valid link'}).waitFor();
  await link.fill('https://example.com/e2e-gazette');
  await side.getByLabel('Link text').fill('Read the article');
  await side.getByLabel('Logo or photo').click();
  const dlg = page.locator('dialog.dlg');
  await dlg.locator('input[type=file]').setInputFiles(resolve(SITE, 'assets/img/social-6.jpg'));
  await dlg.locator('.pick-status', {hasText: 'Uploaded'}).waitFor({timeout: 60000});
  await dlg.getByLabel('Describe the photo (alt text)').fill('E2E Gazette logo');
  await dlg.getByRole('button', {name: 'Use this image'}).click();
  await page.locator('.status', {hasText: 'Draft saved'}).waitFor({timeout: 20000});
  await frame.locator('.press-index--more > .press-item').nth(3).waitFor({timeout: 20000});
  const card = frame.locator('.press-index--more > .press-item').nth(1);
  assert.equal(await card.locator('.press-pub').textContent(), 'E2E Gazette');
  assert.match(await card.locator('img').getAttribute('src'), /^\/media\//);
  await shot(page, 'ed-03-press');
});

test('Tracking & Integrations: validated IDs, duplicate warning, the existing Google Ads ID kept', async () => {
  await page.locator('.nav-link', {hasText: 'Tracking & Integrations'}).click();
  const ga = page.getByRole('group', {name: 'Google Analytics 4', exact: true});
  await ga.getByLabel('Measurement ID').fill('UA-12345-1');
  await ga.locator('.field-error', {hasText: 'does not look right'}).waitFor();
  await ga.getByLabel('Measurement ID').fill('G-E2ETEST123');
  await ga.getByLabel('Active').check();
  const gtm = page.getByRole('group', {name: 'Google Tag Manager', exact: true});
  await gtm.getByLabel('Container ID').fill('GTM-E2E1234');
  await gtm.getByLabel('Active').check();
  await page.locator('.callout--warn', {hasText: 'counted twice'}).waitFor({timeout: 20000});
  await page.getByRole('group', {name: 'Google Tag Manager', exact: true}).getByLabel('Active').uncheck();
  await page.locator('.status', {hasText: 'Draft saved'}).waitFor({timeout: 20000});
  const ads = page.getByRole('group', {name: 'Google Ads', exact: true});
  assert.equal(await ads.getByLabel('Conversion ID').inputValue(), 'AW-18511490026');
  await shot(page, 'ed-04-tracking');
});

test('no console errors or CSP violations during the session', async () => {
  const problems = page.problems.filter(p => !/status of 401/.test(p));
  await writeFile(resolve(ARTIFACTS, 'editor-console.txt'), problems.join('\n'));
  assert.deepEqual(problems, []);
});
