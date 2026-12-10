/* Group "history": restore an earlier publication as a draft (the website
   does not change), and the editor on a phone.
   Run after "publish": npm run test:e2e -- history */

import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {launch, trackedPage, signIn, canvasFrame, shot} from './browser.mjs';
import {startNetlify, stopNetlify, PANEL} from './netlify-local.mjs';

let browser;
before(async () => {
  await startNetlify({build: false});
  browser = await launch();
});
after(async () => {
  await browser?.close();
  stopNetlify();
});

test('restore publication #1 as a draft; the public site is untouched until the next publish', async () => {
  const context = await browser.newContext({viewport: {width: 1280, height: 800}});
  const page = await trackedPage(context);
  await signIn(page);
  await page.locator('.nav-link', {hasText: 'History'}).click();
  const first = page.locator('.hist li', {hasText: '#1'});
  await first.getByRole('button', {name: 'Restore'}).click();
  await page.locator('dialog.dlg').getByRole('button', {name: 'Restore as draft'}).click();
  await page.locator('.toast', {hasText: 'restored to your drafts'}).waitFor({timeout: 30000});
  await shot(page, 'his-01-history');
  await page.locator('.nav-link', {hasText: 'Home'}).click();
  const line = canvasFrame(page).locator('.line-in').first();
  await line.waitFor({timeout: 60000});
  assert.equal((await line.textContent()).trim(), 'Built in hospitality.');
  assert.match(await page.locator('.btn--publish').textContent(), /Publish \(\d\)/);
  assert.match(await (await fetch(`${PANEL}/`)).text(), /end to end/, 'the live site still shows the last publication');
  assert.deepEqual(page.problems.filter(p => !/status of 401/.test(p)), []);
  await context.close();
});

test('the editor works on a phone: sign in, tap a text, open settings', async () => {
  const phone = await browser.newContext({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true});
  const m = await trackedPage(phone);
  await signIn(m);
  await m.locator('.screen-head h1', {hasText: 'Create an Article'}).waitFor({timeout: 30000});
  assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Create an Article: no horizontal scroll');
  await shot(m, 'his-02a-create-article-phone');
  await m.locator('.menu-btn').tap();
  await m.locator('.nav-link', {hasText: 'Home'}).tap();
  const line = canvasFrame(m).locator('.line-in').first();
  await line.waitFor({timeout: 60000});
  await line.tap();
  await m.locator('.inspector .field').first().waitFor({timeout: 20000});
  await shot(m, 'his-02-editor-phone');
  await m.locator('.menu-btn').tap();
  await m.locator('.nav-link', {hasText: 'Site Settings'}).tap();
  await m.locator('.screen-head h1', {hasText: 'Site Settings'}).waitFor();
  assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal scroll');
  await shot(m, 'his-03-settings-phone');
  await phone.close();
});
