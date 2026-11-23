import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseHTML} from 'linkedom';
import {renderDocument, stripCmsAttributes, safeUrl, readText, writeText} from '../shared/render.mjs';
import {validateDoc, collectMedia} from '../shared/validate.mjs';
import {trackingConfig, trackingActive, trackingWarnings} from '../shared/tracking.mjs';
import {renderPage, loadLocalContent, validateAll} from '../build/vite-plugin.mjs';
import {DOC_IDS, PAGES, SCHEMA} from '../shared/schema.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const clone = v => JSON.parse(JSON.stringify(v));

function render(html, page, site = {}, ctx = {}) {
  const {document} = parseHTML(`<!DOCTYPE html><html><head><title data-cms="t">x</title></head><body>${html}</body></html>`);
  renderDocument(document, {page, site}, {page: 'x', path: '/x/', escapeRcdata: true, ...ctx});
  stripCmsAttributes(document);
  return document.toString();
}

test('safeUrl accepts site paths and web links, rejects script and protocol-relative URLs', () => {
  for (const ok of ['/press/', '#about', 'https://example.com/a?b=1', 'mailto:alex@aringleb.com', 'tel:+13055550100']) assert.equal(safeUrl(ok), ok);
  for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', ' javascript:alert(1)', 'data:text/html,<script>', '//evil.example', '/\\evil', 'https://user:pw@example.com', 'vbscript:x', 'https://exa mple.com', '#"><script>', 'java\nscript:alert(1)']) assert.equal(safeUrl(bad), null, bad);
});

test('text content is escaped, including the <title> that linkedom would not escape', () => {
  const out = render('<p data-cms="p"></p>', {t: '</title><script>alert(1)</script>', p: '<img src=x onerror=alert(1)>'});
  assert.ok(!out.includes('<script>alert(1)'), out);
  assert.ok(!out.includes('<img src=x'), out);
  assert.match(out, /<title>&lt;\/title&gt;&lt;script&gt;/);
});

test('rich text only ever produces strong, em and br', () => {
  const out = render('<p data-cms="p"></p>', {p: [{text: 'a<b>', marks: ['strong', 'script']}, {text: 'c\nd', marks: ['em']}, {text: '<i onclick=x>'}]});
  assert.match(out, /<p><strong>a&lt;b&gt;<\/strong><em>c<\/em><br><em>d<\/em>&lt;i onclick=x&gt;<\/p>/);
});

test('attribute templates refuse unsafe URLs and never write event handlers', () => {
  const out = render('<a data-cms-attr="href:{u};onclick:{u};style:{u}">x</a><img data-cms-attr="src:{u}">', {u: 'javascript:alert(1)'});
  assert.ok(!/href=|onclick|style=|src=/.test(out.split('<body>')[1]), out);
  const q = render('<meta data-cms-attr="content:{d}">', {d: '"><script>alert(1)</script>'});
  assert.ok(!q.includes('"><script>'), q);
});

test('lists render from data, honour conditions and remove the template', () => {
  const html = '<ul data-cms-list="items"><template data-cms-template><li data-cms-attr="id:{_key}-t;data-i:{$n2}"><a data-cms-if="url" data-cms-attr="href:{url}" data-cms="label"></a><span data-cms-if="!url" data-cms="label"></span></li></template></ul>';
  const out = render(html, {items: [{_key: 'a', label: 'One', url: '/press/'}, {_key: 'b', label: 'Two', url: ''}]});
  const {document} = parseHTML(out);
  const [a, b] = document.querySelectorAll('li');
  assert.equal(a.id, 'a-t');
  assert.equal(a.getAttribute('data-i'), '01');
  assert.equal(a.innerHTML, '<a href="/press/">One</a>');
  assert.equal(b.id, 'b-t');
  assert.equal(b.innerHTML, '<span>Two</span>');
  assert.ok(!out.includes('template'));
});

test('home links get their original page-relative spelling back', () => {
  const html = '<nav data-cms-list="site.nav"><template data-cms-template><a data-cms="label" data-cms-attr="href:{url}" data-cms-current="url"></a></template></nav>';
  const site = {nav: [{_key: 'a', label: 'About', url: '/#about'}, {_key: 'p', label: 'Press', url: '/press/'}]};
  assert.match(render(html, {}, site, {isHome: true, path: '/'}), /href="#about">About<\/a>.*href="press\/">Press/s);
  const {document} = parseHTML(render(html, {}, site, {path: '/press/'}));
  const [about, press] = document.querySelectorAll('a');
  assert.equal(about.getAttribute('href'), '/#about');
  assert.equal(about.hasAttribute('aria-current'), false);
  assert.equal(press.getAttribute('aria-current'), 'page');
});

test('readText is the inverse of writeText for rich text and kept children', () => {
  const {document} = parseHTML('<p id="p" data-cms-suffix=" ↗"><span data-cms-keep>!</span></p>');
  const p = document.getElementById('p');
  const spans = [{text: 'Born in '}, {text: 'Bochum', marks: ['strong']}, {text: ' and\nnext '}, {text: 'line', marks: ['em']}];
  writeText(p, spans, {});
  assert.deepEqual(readText(p, {rich: true}), spans);
  assert.equal(p.lastChild.textContent, '!');
});

test('the migrated content validates for publishing and round-trips through validation', async () => {
  const {docs} = await loadLocalContent();
  const clean = validateAll(docs);
  for (const id of DOC_IDS) assert.deepEqual(clean[id], docs[id], `${id} changed under validation`);
});

test('validation: drafts may be incomplete, publishing may not', () => {
  const draft = validateDoc('contact', {header: {kicker: '', title: [], dek: ''}}, {mode: 'draft'});
  assert.equal(draft.errors.length, 0);
  const pub = validateDoc('contact', {header: {kicker: '', title: [], dek: ''}}, {mode: 'publish'});
  assert.ok(pub.errors.some(e => e.path === 'header.kicker'));
});

test('validation rejects foreign image sources, bad links, oversize text and unknown keys', async () => {
  const {docs} = await loadLocalContent();
  const home = clone(docs.home);
  home.hero.image.src = 'https://evil.example/x.png';
  home.hero.cta.url = 'javascript:alert(1)';
  home.quote.text = 'x'.repeat(5000);
  home.hacker = '<script>';
  home.about.paragraphs[0].text = [{text: 'x', marks: ['script']}];
  const {value, errors} = validateDoc('home', home, {mode: 'draft'});
  const paths = errors.map(e => e.path);
  assert.ok(paths.includes('hero.image'));
  assert.ok(paths.includes('hero.cta.url'));
  assert.ok(paths.includes('quote.text'));
  assert.ok(paths.includes('about.paragraphs.0.text'));
  assert.equal(value.hacker, undefined);
  assert.equal(value.hero.cta.url, '');
  assert.equal(value.quote.text.length, SCHEMA.home.fields.quote.fields.text.max);
});

test('conditional requirements: plate only without image, link text only with a link', () => {
  const item = {_key: 'x', badge: 'b', publication: 'p', description: 'd', image: null, plate: [], url: 'https://example.com', ctaLabel: '', staticLabel: ''};
  const {errors} = validateDoc('press', {lead: [item]}, {mode: 'publish'});
  const paths = errors.map(e => e.path);
  assert.ok(paths.includes('lead.0.plate'));
  assert.ok(paths.includes('lead.0.ctaLabel'));
  assert.ok(!paths.includes('lead.0.staticLabel'));
});

test('list keys are kept stable and de-duplicated', () => {
  const {value, errors} = validateDoc('site', {nav: [{_key: 'a', label: 'A', url: '/'}, {_key: 'a', label: 'B', url: '/'}]}, {mode: 'draft'});
  assert.equal(value.nav[0]._key, 'a');
  assert.notEqual(value.nav[1]._key, 'a');
  assert.ok(errors.length);
});

test('tracking: only valid, enabled IDs reach the page; warnings flag likely double counting', () => {
  const t = {
    consent: {title: 'T', body: 'B', accept: 'A', reject: 'R', privacyUrl: 'javascript:x', privacyLabel: 'P'},
    gtm: {enabled: true, id: 'GTM-ABC123'},
    ga4: {enabled: true, id: 'G-ABC1234567'},
    googleAds: {enabled: false, id: 'AW-123456789'},
    metaPixel: {enabled: true, id: '123"><script>'},
  };
  const cfg = trackingConfig(t);
  assert.equal(cfg.gtm, 'GTM-ABC123');
  assert.equal(cfg.ga4, 'G-ABC1234567');
  assert.equal(cfg.ads, '');
  assert.equal(cfg.meta, '');
  assert.equal(cfg.text.privacyUrl, '');
  assert.ok(trackingActive(t));
  assert.equal(trackingWarnings(t).length, 1);
  const v = validateDoc('tracking', {...t, googleAds: {enabled: true, id: ''}}, {mode: 'publish'});
  assert.ok(v.errors.some(e => e.path === 'googleAds.id'));
  assert.ok(v.errors.some(e => e.path === 'metaPixel.id'));
});

test('rendered pages carry no editor vocabulary and put tracking IDs only in inert JSON', async () => {
  const {docs} = await loadLocalContent();
  for (const [id, page] of Object.entries(PAGES)) {
    const html = renderPage(await readFile(resolve(root, page.template), 'utf8'), id, docs);
    assert.ok(!/data-cms/.test(html), `${id} leaks data-cms attributes`);
    assert.ok(!/<template/.test(html), `${id} leaks a template`);
    const cfg = JSON.parse(parseHTML(html).document.getElementById('cms-tracking').textContent);
    assert.equal(cfg.ads, 'AW-18511490026');
    assert.ok(!/googletagmanager\.com\/gtag\/js/.test(html), `${id} loads a tag before consent`);
  }
  const noTracking = clone(docs);
  noTracking.tracking.googleAds.enabled = false;
  const html = renderPage(await readFile(resolve(root, 'index.html'), 'utf8'), 'home', noTracking);
  assert.ok(!html.includes('cms-tracking') && !html.includes('footer-cookie'));
});

test('a hostile content value cannot break out of the tracking JSON', async () => {
  const {docs} = await loadLocalContent();
  const d = clone(docs);
  d.tracking.consent.body = '</script><script>alert(1)</script>';
  const html = renderPage(await readFile(resolve(root, 'contact/index.html'), 'utf8'), 'contact', d);
  assert.ok(!html.includes('</script><script>alert(1)'));
});

test('media references are collected for deletion safety', () => {
  const refs = collectMedia({a: {src: '/media/0123456789abcdef0123456789abcdef-w800.webp', asset: '0123456789abcdef0123456789abcdef', srcset: [['/media/0123456789abcdef0123456789abcdef-w1200.webp', 1200]]}, b: [{src: '/assets/img/x.webp'}]});
  assert.ok(refs.has('asset:0123456789abcdef0123456789abcdef'));
  assert.ok(refs.has('/media/0123456789abcdef0123456789abcdef-w1200.webp'));
  assert.ok(!refs.has('/assets/img/x.webp'));
});

test('every binding in the templates points at a field that exists in the schema', async () => {
  const {docs} = await loadLocalContent();
  const missing = [];
  for (const [id, page] of Object.entries(PAGES)) {
    const {document} = parseHTML(await readFile(resolve(root, page.template), 'utf8'));
    for (const el of document.querySelectorAll('[data-cms],[data-cms-img],[data-cms-list]')) {
      for (const attr of ['data-cms', 'data-cms-img', 'data-cms-list']) {
        const path = el.getAttribute(attr);
        if (!path || path.startsWith('$')) continue;
        const inItem = el.parentElement?.closest?.('template') || el.closest('template');
        if (inItem && !path.startsWith('site.') && !path.startsWith('@')) continue; // item-relative, checked by rendering
        const [doc, rest] = path.startsWith('site.') ? ['site', path.slice(5)] : path.startsWith('@') ? [path.slice(1).split('.')[0], path.slice(1).split('.').slice(1).join('.')] : [id, path];
        const value = rest.split('.').reduce((v, k) => v?.[k], docs[doc]);
        if (value === undefined) missing.push(`${page.template}: ${attr}="${path}"`);
      }
    }
  }
  assert.deepEqual(missing, []);
});
