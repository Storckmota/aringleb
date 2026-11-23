/* Group "publish": publish from the editor, the "Netlify" build hook rebuilds
   the site from the CMS, and the public site shows every change.
   Run after the "editor" group: npm run test:e2e -- publish */

import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readdir, readFile, stat} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {launch, trackedPage, signIn, shot} from './browser.mjs';
import {startNetlify, stopNetlify, hooks, lastBuild, PANEL, SITE} from './netlify-local.mjs';

const NEW_HEADLINE = 'Built in hospitality, end to end.';
const DIST = resolve(SITE, 'dist');
let browser;

before(async () => {
  await startNetlify({build: false});
  browser = await launch();
});
after(async () => {
  await browser?.close();
  stopNetlify();
});

test('publish: one rebuild is requested and the editor confirms the site is live', async () => {
  const context = await browser.newContext({viewport: {width: 1280, height: 800}});
  const page = await trackedPage(context);
  await signIn(page);
  assert.match(await page.locator('.btn--publish').textContent(), /Publish \(\d\)/);
  await page.locator('.btn--publish').click();
  const dlg = page.locator('dialog.dlg');
  await dlg.getByLabel('What changed? (optional, shown in History)').fill('End-to-end test publication');
  await dlg.getByRole('button', {name: 'Publish now'}).click();
  // Either the progress dialog, or the message the client would read.
  await page.locator('dialog.dlg h2', {hasText: 'Publishing'}).or(page.locator('dialog.dlg .problems .form-msg')).first().waitFor({timeout: 60000});
  const refused = await page.locator('dialog.dlg .problems').count() ? await page.locator('dialog.dlg .problems').first().innerText() : '';
  assert.equal(refused.trim(), '', `publishing was refused: ${refused}`);
  await shot(page, 'pub-01-publishing');
  await page.locator('dialog.dlg h2', {hasText: /^Published$/}).waitFor({timeout: 900000});
  await lastBuild();
  assert.equal(hooks.length, 1, 'exactly one rebuild was requested');
  await shot(page, 'pub-02-published');
  await page.locator('dialog.dlg').getByRole('button', {name: 'Close'}).first().click();
  assert.match(await page.locator('.status').textContent(), /Everything is published/);
  await context.close();
});

test('the public site shows every change in its HTML, with no editor traces', async () => {
  const html = await (await fetch(`${PANEL}/`)).text();
  assert.match(html, /Built in hospitality, end to end\./, 'headline is in the HTML itself (SEO, no JavaScript needed)');
  assert.match(html, /<meta name="description" content="Alexander Ringleb, Miami hospitality operator\. Description edited by the end-to-end test\.">/);
  assert.match(html, /Press &amp; Media|Press & Media/);
  assert.match(html, /40\+ Years · Tested/);
  assert.ok(!/data-cms|<template/.test(html), 'no editor vocabulary in public pages');
  const press = await (await fetch(`${PANEL}/press/`)).text();
  assert.match(press, /E2E Gazette/);
  assert.match(press, /href="https:\/\/example\.com\/e2e-gazette"/);
});

test('the public site does not depend on the CMS being up', async () => {
  const pages = ['index.html', 'press/index.html', 'insights/index.html', 'opportunities/index.html', 'contact/index.html'];
  for (const p of pages) {
    const html = await readFile(join(DIST, p), 'utf8');
    assert.ok(!/localhost:8787|workers\.dev|\/api\//.test(html), `${p} never calls the CMS`);
  }
  const media = await readdir(join(DIST, 'media'));
  const used = [...(await readFile(join(DIST, 'index.html'), 'utf8')).matchAll(/\/media\/([a-f0-9]{32}-w\d+\.\w+)/g)].map(m => m[1]);
  assert.ok(used.length > 0);
  for (const f of used) assert.ok(media.includes(f), `${f} is shipped inside the deploy`);
  assert.ok((await stat(join(DIST, 'media', used[0]))).size > 1000);
});

test('consent: nothing tracks before Accept; then one Google tag for GA4 and Google Ads; Decline loads nothing', async () => {
  const pub = await browser.newContext({viewport: {width: 1440, height: 900}});
  const requests = [];
  await pub.route('**/*', route => {
    const u = new URL(route.request().url());
    requests.push(u.href);
    return u.hostname === 'localhost' ? route.continue() : route.abort();
  });
  const p = await pub.newPage();
  await p.goto(`${PANEL}/?static=1`);
  const about = p.locator('.about-shot img');
  await about.scrollIntoViewIfNeeded();
  await p.waitForFunction(() => document.querySelector('.about-shot img').naturalWidth > 0);
  assert.equal(await about.getAttribute('alt'), 'Alexander Ringleb, uploaded in the end-to-end test');
  assert.ok(!requests.some(u => u.includes('googletagmanager')), 'no tag before consent');
  await p.locator('.consent').waitFor();
  await shot(p, 'pub-03-consent');
  await p.getByRole('button', {name: 'Accept'}).click();
  await p.waitForTimeout(300);
  const gtags = await p.evaluate(() => [...document.scripts].filter(s => s.src.includes('googletagmanager.com/gtag/js')).length);
  assert.equal(gtags, 1);
  const configured = await p.evaluate(() => window.dataLayer.filter(e => e[0] === 'config').map(e => e[1]).sort());
  assert.deepEqual(configured, ['AW-18511490026', 'G-E2ETEST123']);
  await pub.close();

  const declined = await browser.newContext();
  await declined.route('**/*', route => (new URL(route.request().url()).hostname === 'localhost' ? route.continue() : route.abort()));
  const d = await declined.newPage();
  await d.goto(`${PANEL}/contact/`);
  await d.getByRole('button', {name: 'Decline'}).click();
  await d.reload();
  assert.equal(await d.evaluate(() => [...document.scripts].filter(s => /googletagmanager|fbevents/.test(s.src)).length), 0);
  await declined.close();
});

test('phone: the public site has no horizontal scroll', async () => {
  const phone = await browser.newContext({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true});
  const m = await phone.newPage();
  for (const path of ['/?static=1', '/press/', '/opportunities/']) {
    await m.goto(`${PANEL}${path}`);
    await m.waitForTimeout(500);
    assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${path}`);
  }
  await shot(m, 'pub-04-phone');
  await phone.close();
});

test('the site build passes its own link and asset check', async () => {
  const out = await new Promise((res, rej) => {
    const c = spawn('node', ['scripts/site-check.mjs'], {cwd: SITE, shell: process.platform === 'win32'});
    let s = '';
    c.stdout.on('data', x => { s += x; });
    c.stderr.on('data', x => { s += x; });
    c.on('close', code => (code === 0 ? res(s) : rej(new Error(s))));
  });
  assert.match(out, /Site check passed/);
});
