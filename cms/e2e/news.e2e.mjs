/* Group "news": Create an Article → Generate Draft → edit → reopen →
   publish by hand. The AI is a local stand-in (fake-gemini.mjs): the real
   Worker, D1, R2, editor and site build run; only Google is simulated.
   Run after "history" (it signs in with the passkey made by "editor"):
     npm run test:e2e -- news */

import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {stat, readdir, readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {launch, trackedPage, signIn, canvasFrame, shot} from './browser.mjs';
import {startNetlify, stopNetlify, PANEL, SITE, hooks} from './netlify-local.mjs';
import {startFakeGemini, stopFakeGemini, fake} from './fake-gemini.mjs';

// Which AI route the runner set up (scripts/e2e.mjs --ai=openrouter).
const AI = process.env.E2E_AI === 'openrouter' ? 'openrouter' : 'gemini';

const WORKER = 'http://localhost:8787';
// A real Reel from the site (2:17, 7.8 MB, H.264 + AAC), read only.
const VIDEO = resolve(SITE, 'public/assets/video/social-6.mp4');
const LINK = 'https://www.instagram.com/reel/DAbcE2Etest1/';
const CAPTION = 'Mid-tier restaurants in Miami are closing. Here is why. #miami #restaurants';
const EDITED = 'Why Miami’s mid-tier restaurants are closing';
const SLUG = 'why-miamis-mid-tier-restaurants-are-closing';

let browser;
let context;
let page;
let runRequest = null;
let before0 = null;

before(async () => {
  await startFakeGemini();
  await startNetlify({build: true});
  browser = await launch();
  context = await browser.newContext({viewport: {width: 1280, height: 900}});
  page = await trackedPage(context);
  page.on('request', r => { if (r.method() === 'POST' && /\/api\/news\/generations\/[a-f0-9]{32}\/run$/.test(r.url())) runRequest = {url: r.url(), auth: r.headers().authorization}; });
});
after(async () => {
  await browser?.close();
  stopNetlify();
  stopFakeGemini();
});

const releaseCount = () => page.evaluate(() => fetch('/api/releases').then(r => r.json()).then(d => d.releases.length));
const saved = () => page.locator('.status', {hasText: 'Draft saved'}).waitFor({timeout: 30000});
const field = name => page.locator(`.screen--article [data-path$=".${name}"]`).locator('input, textarea, select').first();

/* Nothing for Publish: the button reads "Published" and is off, there is no
   dot on Articles, the server lists no change, and no publication or website
   build happened since the baseline. */
async function nothingToPublish(when) {
  const btn = page.locator('.btn--publish');
  assert.equal((await btn.textContent()).trim(), 'Published', `${when}: the Publish button`);
  assert.ok(await btn.isDisabled(), `${when}: Publish is off`);
  assert.ok(await page.locator('.nav-link', {hasText: 'Articles'}).locator('.dot').isHidden(), `${when}: no dot on Articles`);
  assert.deepEqual((await page.evaluate(() => fetch('/api/docs').then(r => r.json()))).changed, [], `${when}: the server lists no change`);
  assert.equal(await releaseCount(), before0.releases, `${when}: no publication`);
  assert.equal(hooks.length, before0.hooks, `${when}: no website build`);
}

async function publishNow() {
  await page.locator('.btn--publish').click();
  const dlg = page.locator('dialog.dlg');
  const listed = (await dlg.locator('.changed-list').textContent()).trim();
  await dlg.getByRole('button', {name: 'Publish now'}).click();
  await page.locator('.toast', {hasText: 'Your changes are live'}).waitFor({timeout: 420000});
  // Two buttons close it (the × and "Close"), as in the publish group.
  await dlg.getByRole('button', {name: 'Close'}).first().click();
  await dlg.waitFor({state: 'hidden'});
  return listed;
}

test('after signing in, the editor opens on “Create an Article”, with every other screen in the menu', async () => {
  await signIn(page);
  await page.locator('.screen-head h1', {hasText: 'Create an Article'}).waitFor({timeout: 30000});
  assert.equal(await page.locator('.nav-link[aria-current]').textContent(), 'Create an Article');
  for (const name of ['Articles', 'Home', 'Press', 'Site Settings', 'Media', 'History']) assert.equal(await page.locator('.nav-link', {hasText: name}).count() > 0, true, name);
  await shot(page, 'news-01-create');
  // Start from "everything is published", so that Publish staying off below
  // is a real check: publish what the earlier groups left as drafts.
  if (await page.locator('.btn--publish').isEnabled()) await publishNow();
  before0 = {releases: await releaseCount(), hooks: hooks.length};
  await nothingToPublish('at the start');
});

test('link, video and caption are saved as a draft as soon as they are entered', async () => {
  await page.fill('#news-url', 'https://www.instagram.com/iamalexander.r/');
  assert.match(await page.locator('#news-url-err').textContent(), /one Instagram post or Reel/);
  await page.fill('#news-url', LINK);
  assert.equal(await page.locator('#news-url-err').textContent(), '');
  await page.setInputFiles('.news-video-box input[type=file]', VIDEO);
  await page.locator('.toast', {hasText: 'Video attached.'}).waitFor({timeout: 180000});
  await page.fill('#news-caption', CAPTION);
  await saved();
  assert.match(await page.evaluate(() => location.hash), /^#\/news\/article-[a-z0-9]+$/, 'the address now reopens this article');
  assert.match(await page.locator('.news-card--gen').textContent(), /the whole video .* and the caption/);
  await nothingToPublish('a new draft with its link, video and caption');
  await shot(page, 'news-02-material');
});

test('Generate Draft when the AI is busy: a clear message, nothing lost, “Try again”', async () => {
  fake.failNext.push(503);
  await page.getByRole('button', {name: 'Generate Draft'}).click();
  const err = page.locator('.callout--error');
  await err.waitFor({timeout: 180000});
  assert.match(await err.textContent(), /No draft this time\. The AI service had a problem/);
  assert.match(await err.textContent(), /Your link, video and caption are saved/);
  assert.equal(await page.inputValue('#news-url'), LINK);
  assert.equal(await page.inputValue('#news-caption'), CAPTION);
  assert.equal(await page.locator('.news-video').count(), 1);
  assert.equal(await page.inputValue('#news-title'), '', 'nothing was written into the article');
  await shot(page, 'news-03-failure');
  // Kept by the server, not just by this page: reloaded, the failure, the
  // material and “Try again” are all still there.
  await page.reload();
  await page.locator('.callout--error', {hasText: 'No draft this time.'}).waitFor({timeout: 60000});
  assert.equal(await page.inputValue('#news-url'), LINK);
  assert.equal(await page.inputValue('#news-caption'), CAPTION);
  assert.equal(await page.locator('.news-video').count(), 1);
  assert.equal(await page.getByRole('button', {name: 'Try again'}).count(), 1);
  await nothingToPublish('after a failed generation');
});

test('Try again: the suggestion fills title, summary and text; the AI got exactly the material sent; nothing was published', async () => {
  await page.getByRole('button', {name: 'Try again'}).click();
  await page.waitForFunction(t => document.getElementById('news-title')?.value === t, fake.answer.title, {timeout: 180000});
  assert.equal(await field('summary').inputValue(), fake.answer.summary);
  assert.equal(await field('body').inputValue(), fake.answer.paragraphs.join('\n\n'));
  assert.equal(await field('slug').inputValue(), 'miamis-dining-squeeze-why-mid-tier-restaurants-are-closing');
  assert.equal(await page.locator('.ai-checks li').count(), 2);
  assert.match(await page.locator('.ai-found').textContent(), /restaurant closures/);
  const size = (await stat(VIDEO)).size;
  if (AI === 'openrouter') {
    // One request per run, the video inside it; OpenRouter does not report
    // the video's length, so none is shown.
    assert.match(await page.locator('.ai-result').textContent(), /whole video at one frame per second, with its sound and the caption/);
    assert.equal(fake.chats.length, 2, 'one request per run');
    assert.equal(fake.uploads.length + fake.generations.length, 0, 'nothing sent to the Gemini API');
    for (const c of fake.chats) {
      assert.equal(c.model, 'google/gemini-3.8-flash');
      assert.equal(c.videoBytes, size, 'the whole video reached the AI');
      assert.equal(c.contentLength, c.received, 'sent with its length, not chunked');
    }
    const last = fake.chats.at(-1).body;
    assert.ok(last.messages[1].content.find(p => p.type === 'text').text.includes(CAPTION), 'the caption, as pasted');
    assert.ok(last.response_format?.json_schema?.schema, 'answer shape requested');
  } else {
    assert.match(await page.locator('.ai-result').textContent(), /whole video \(2:17\) at one frame per second, with its sound and the caption/);
    assert.equal(fake.uploads.length, 2, 'one upload per run');
    for (const u of fake.uploads) {
      assert.equal(u.bytes, size, 'the whole video reached the AI');
      assert.equal(u.contentLength, size, 'sent with its length, not chunked');
      assert.equal(u.mime, 'video/mp4');
    }
    assert.equal(fake.deleted.length, 2, 'the AI’s copy is deleted after each run');
    const last = fake.generations.at(-1).body;
    assert.ok(last.contents[0].parts[1].text.includes(CAPTION), 'the caption, as pasted');
    assert.ok(last.generationConfig.responseJsonSchema, 'answer shape requested');
    assert.equal(fake.chats.length, 0, 'nothing sent to OpenRouter');
  }
  assert.deepEqual(fake.problems, [], 'every request as the AI service documents it');
  assert.ok(!fake.requests.some(r => r.headers.origin || r.headers.cookie), 'the server, not the browser, talks to the AI');

  assert.equal(await page.inputValue('#news-url'), LINK, 'Try again kept the link');
  assert.equal(await page.inputValue('#news-caption'), CAPTION, 'and the caption');
  assert.equal(await page.locator('.news-video').count(), 1, 'and the video');
  assert.equal(await page.getByRole('button', {name: 'Put back my text'}).count(), 0, 'the article was empty: nothing to put back');
  await saved();
  await nothingToPublish('after generating a draft');
  await shot(page, 'news-04-draft');
});

test('edit the draft, leave, and reopen it: everything is where it was', async () => {
  await page.fill('#news-title', EDITED);
  assert.equal(await field('slug').inputValue(), SLUG, 'the address follows the title');
  await field('body').fill(`${fake.answer.paragraphs.join('\n\n')}\n\nAn editor's own closing line.`);
  await saved();
  await nothingToPublish('after editing the draft');
  const hash = await page.evaluate(() => location.hash);
  await page.locator('.nav-link', {hasText: 'Home'}).click();
  await canvasFrame(page).locator('.line-in').first().waitFor({timeout: 60000});
  await page.goto(`${PANEL}/admin/${hash}`);
  await page.waitForFunction(t => document.getElementById('news-title')?.value === t, EDITED, {timeout: 60000});
  assert.match(await field('body').inputValue(), /editor's own closing line\.$/);
  assert.equal(await page.inputValue('#news-url'), LINK);
  assert.equal(await page.inputValue('#news-caption'), CAPTION);
  assert.equal(await page.locator('.news-video').count(), 1);
  await page.locator('.ai-result').waitFor({timeout: 30000});
  assert.equal(await page.getByRole('button', {name: 'Use this suggestion'}).count(), 1, 'the suggestion is kept, not forced over the edits');
  await page.locator('.nav-link', {hasText: 'Articles'}).click();
  const row = page.locator('.news-list li', {hasText: EDITED});
  assert.match(await row.textContent(), /Draft/);
  await shot(page, 'news-05-list');
  await row.getByRole('link', {name: 'Edit'}).click();
  await page.waitForFunction(t => document.getElementById('news-title')?.value === t, EDITED, {timeout: 30000});
});

test('Generate Draft over edited text asks first; “Put back my text” then restores the text', async () => {
  await page.getByRole('button', {name: 'Generate Draft'}).click();
  await page.locator('dialog.dlg').getByRole('button', {name: 'Generate and replace'}).click();
  await page.waitForFunction(t => document.getElementById('news-title')?.value === t, fake.answer.title, {timeout: 180000});
  const putBack = page.getByRole('button', {name: 'Put back my text'});
  await putBack.waitFor({timeout: 30000});
  await saved();
  await nothingToPublish('after generating over the edited text');
  await shot(page, 'news-05b-replaced');
  await putBack.click();
  await page.waitForFunction(t => document.getElementById('news-title')?.value === t, EDITED, {timeout: 30000});
  assert.match(await field('body').inputValue(), /editor's own closing line\.$/);
  assert.equal(await field('slug').inputValue(), SLUG, 'the address comes back with the title');
  assert.equal(await putBack.count(), 0, 'put back once, nothing more to put back');
  await saved();
  await nothingToPublish('after putting the text back');
  assert.deepEqual(fake.problems, [], 'every request as the AI service documents it');
});

test('the AI endpoints: a session to start, a short-lived token to run, once', async () => {
  const anon = await fetch(`${PANEL}/api/news/generations`, {method: 'POST', headers: {'Content-Type': 'application/json', Origin: PANEL}, body: '{"article":"article-x"}'});
  assert.equal(anon.status, 401);
  assert.equal((await fetch(`${PANEL}/api/news/ai`)).status, 401);
  const status = await page.evaluate(() => fetch('/api/news/ai').then(r => r.json()));
  assert.equal(status.configured, true);
  assert.equal(status.model, 'gemini-3.8-flash');
  assert.equal(status.limits.videoSeconds, 180);
  const forged = await fetch(`${WORKER}/api/news/generations/${'0'.repeat(32)}/run`, {method: 'POST', headers: {Authorization: `Bearer ${'0'.repeat(32)}.1.99999999999999.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`, Origin: PANEL}});
  assert.equal(forged.status, 401);
  assert.ok(runRequest, 'the browser ran the generation straight on the CMS server');
  assert.ok(runRequest.url.startsWith(WORKER), 'past the 26-second proxy');
  const replay = await fetch(runRequest.url, {method: 'POST', headers: {Authorization: runRequest.auth, Origin: PANEL}});
  assert.equal(replay.status, 409, 'a run cannot be repeated (or a token reused) to spend more');
  assert.equal(replay.headers.get('access-control-allow-origin'), PANEL);
  const noCsrf = await page.evaluate(() => fetch('/api/news/generations', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{"article":"article-x"}'}).then(r => r.status));
  assert.equal(noCsrf, 403, 'starting one needs the CSRF token like every other change');
});

test('publish by hand: own page, a place in the Press list; drafts and the caption stay private', async () => {
  // A second article that stays a draft.
  await page.locator('.nav-link', {hasText: 'Create an Article'}).click();
  await page.fill('#news-url', 'https://www.instagram.com/p/DAprivate01/');
  await page.fill('#news-caption', 'Private draft caption');
  await page.getByRole('button', {name: 'Write it myself'}).click();
  await page.fill('#news-title', 'Private draft headline');
  await saved();
  await nothingToPublish('a second draft, written by hand');
  await page.locator('.nav-link', {hasText: 'Articles'}).click();
  await page.locator('.news-list li', {hasText: EDITED}).getByRole('link', {name: 'Edit'}).click();
  await page.waitForFunction(t => document.getElementById('news-title')?.value === t, EDITED, {timeout: 30000});

  // Cover from the video, then "On the website".
  await page.evaluate(() => new Promise(r => {
    const v = document.querySelector('.news-video');
    const go = () => { v.addEventListener('seeked', () => r(), {once: true}); v.currentTime = 6; };
    if (v.readyState >= 1) go(); else v.addEventListener('loadedmetadata', go, {once: true});
  }));
  await page.getByRole('button', {name: 'Use this frame as cover'}).click();
  await page.locator('.toast', {hasText: 'Cover photo set from the video.'}).waitFor({timeout: 120000});
  await saved();
  await nothingToPublish('a cover chosen for the draft');
  const videoSrc = await page.locator('.news-video').getAttribute('src');
  assert.match(videoSrc, /^\/media\/[a-f0-9]+\.mp4$/);
  await field('status').selectOption('live');
  await saved();
  await page.locator('.callout', {hasText: 'goes on the website at the next “Publish”'}).waitFor();
  assert.equal((await page.locator('.btn--publish').textContent()).trim(), 'Publish (1)', 'now there is something for the website');
  assert.ok(await page.locator('.btn--publish').isEnabled());
  assert.ok(await page.locator('.nav-link', {hasText: 'Articles'}).locator('.dot').isVisible());
  assert.equal(hooks.length, before0.hooks, 'still no build: only Publish starts one');
  await shot(page, 'news-06-ready');

  assert.equal(await publishNow(), 'News articles', 'the publication lists News only');
  assert.equal(hooks.length, before0.hooks + 1, 'one rebuild, requested by Publish');
  assert.equal(await releaseCount(), before0.releases + 1);

  const press = await (await fetch(`${PANEL}/press/`)).text();
  assert.ok(press.includes(`href="/press/${SLUG}/"`), 'listed on the Press page');
  assert.ok(!press.includes('No published articles yet.'));
  assert.ok(!/Private draft/.test(press), 'the draft is not listed');
  const res = await fetch(`${PANEL}/press/${SLUG}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<h1>Why Miami’s mid-tier restaurants are closing<\/h1>/);
  assert.match(html, /editor's own closing line\./);
  assert.ok(html.includes(`href="${LINK}"`), 'links to the original post');
  assert.ok(!html.includes(CAPTION) && !html.includes('#miami'), 'the caption is not published');
  assert.ok(!/data-cms|localhost:8787|\.mp4/.test(html), 'no editor traces, no CMS calls, no source video');
  assert.equal((await fetch(`${PANEL}/press/private-draft-headline/`)).status, 404);
  const release = await (await fetch(`${WORKER}/api/public/release`)).json();
  assert.equal(release.docs.news.articles.length, 1);
  assert.equal(release.docs.news.articles[0].source.caption, '');
  assert.equal(release.docs.news.articles[0].source.video, null);
  assert.ok(!JSON.stringify(release).includes('Private draft'), 'drafts never leave the CMS');
  assert.match(await (await fetch(`${PANEL}/sitemap.xml`)).text(), new RegExp(`/press/${SLUG}/</loc>`));
  // The deploy itself: no copy of the source video, and neither the caption
  // nor the draft in any page.
  const dist = resolve(SITE, 'dist');
  assert.ok(!existsSync(resolve(dist, videoSrc.slice(1))), 'the source video is not in the deploy');
  const pages = (await readdir(dist, {recursive: true})).filter(f => f.endsWith('.html') || f.endsWith('.xml'));
  assert.ok(pages.some(f => f.replaceAll('\\', '/') === `press/${SLUG}/index.html`), 'the article page is in the deploy');
  for (const f of pages) {
    const text = await readFile(resolve(dist, f), 'utf8');
    assert.ok(!text.includes(CAPTION) && !text.includes('Private draft') && !text.includes(videoSrc), `${f}: no caption, draft or source video`);
  }

  const reader = await trackedPage(context);
  await reader.goto(`${PANEL}/press/${SLUG}/`);
  await reader.locator('.article-cover img').waitFor();
  assert.ok(await reader.locator('.article-cover img').evaluate(i => new Promise(r => (i.complete ? r(i.naturalWidth > 0) : (i.onload = () => r(true), i.onerror = () => r(false))))), 'the cover is part of the deploy');
  await shot(reader, 'news-07-article-page');
  assert.deepEqual(reader.problems, []);
  await reader.close();
  const phone = await browser.newContext({viewport: {width: 390, height: 844}, isMobile: true});
  const m = await phone.newPage();
  await m.goto(`${PANEL}/press/${SLUG}/`);
  assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal scroll on a phone');
  await phone.close();
});

test('after publishing, editing a draft does not bring Publish back', async () => {
  before0 = {releases: await releaseCount(), hooks: hooks.length};
  await nothingToPublish('right after publishing');
  await page.locator('.nav-link', {hasText: 'Articles'}).click();
  await page.locator('.news-list li', {hasText: 'Private draft headline'}).getByRole('link', {name: 'Edit'}).click();
  await page.waitForFunction(() => document.getElementById('news-title')?.value === 'Private draft headline', null, {timeout: 30000});
  await field('summary').fill('Not ready yet.');
  await saved();
  await nothingToPublish('editing a draft after publishing');
});

test('the rest of the editor still works: Home and Press on the canvas, the article in the Press list', async () => {
  await page.locator('.nav-link', {hasText: 'Home'}).click();
  await canvasFrame(page).locator('.line-in').first().waitFor({timeout: 60000});
  await page.locator('.nav-link', {hasText: 'Press'}).click();
  await canvasFrame(page).locator('#blog .article-entry').first().waitFor({timeout: 60000});
  assert.equal(await canvasFrame(page).locator('#blog .article-entry').count(), 1);
  await shot(page, 'news-08-press-canvas');
  assert.deepEqual(page.problems.filter(p => !/status of 40[139]/.test(p)), []);
});
