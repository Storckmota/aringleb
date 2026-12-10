/* Build-time rendering of CMS content into the static pages.

   The pages are rendered into real HTML here, during `vite build`, so every
   word a crawler or a no-JS visitor needs is in the document Netlify serves.
   Nothing about the content depends on JavaScript in the browser.

   Content source, in order:
     1. CMS_API_URL set → the release currently published in the CMS
        (GET /api/public/release). If that request fails or the content does
        not validate, the build fails and Netlify keeps the previous deploy.
     2. otherwise → cms/content/*.json, the migrated production content.
   Images and videos uploaded through the CMS (/media/…) are downloaded and
   shipped inside the deploy, so the public site never depends on the CMS
   being up.

   News: every article marked "On the website" gets its own page at
   /press/<slug>/ (the built Press page with the article as its <main>) and
   an entry in the list in the Press page's Blog section and in the sitemap.
   Drafts are dropped here as well as in the Worker (publicNews). */

import {readFile} from 'node:fs/promises';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseHTML} from 'linkedom';
import {renderDocument, stripCmsAttributes} from '../shared/render.mjs';
import {validateDoc, collectMedia, MEDIA_PATH} from '../shared/validate.mjs';
import {PAGES, DOC_IDS} from '../shared/schema.mjs';
import {trackingConfig, trackingActive} from '../shared/tracking.mjs';
import {publicNews, liveArticles, renderListing, renderArticlePage, renderSitemapPaths, articlePath} from '../shared/news.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SITE_ORIGIN = 'https://aringleb.com';
const pageByTemplate = Object.fromEntries(Object.entries(PAGES).map(([id, p]) => [`/${p.template}`, id]));

export async function loadLocalContent() {
  const docs = {};
  for (const id of DOC_IDS) docs[id] = JSON.parse(await readFile(resolve(here, '../content', `${id}.json`), 'utf8'));
  return {release: {id: 'local', source: 'cms/content'}, docs};
}

export async function loadRemoteContent(apiUrl, {fetchImpl = globalThis.fetch} = {}) {
  const base = new URL(apiUrl);
  if (base.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(base.hostname)) throw new Error('CMS_API_URL must use https');
  const res = await fetchImpl(new URL('/api/public/release', base), {signal: AbortSignal.timeout(30000), redirect: 'error'});
  if (!res.ok) throw new Error(`CMS release fetch failed (${res.status}); keeping the previous deployment`);
  const body = await res.json();
  if (!body || typeof body.docs !== 'object' || !body.release) throw new Error('CMS returned an invalid release');
  return body;
}

export function validateAll(docs) {
  const out = {};
  const problems = [];
  for (const id of DOC_IDS) {
    const {value, errors} = validateDoc(id, docs[id], {mode: 'publish'});
    for (const e of errors) problems.push(`${id}.${e.path}: ${e.message}`);
    out[id] = value;
  }
  if (problems.length) throw new Error(`Published content does not validate; keeping the previous deployment:\n${problems.join('\n')}`);
  return out;
}

const escapeJsonForScript = json => json.replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/* Render one page template. Shared by the plugin and the tests. */
export function renderPage(html, pageId, docs, {release = null, origin = SITE_ORIGIN} = {}) {
  const {document} = parseHTML(html);
  const page = PAGES[pageId];
  const tracking = trackingActive(docs.tracking);
  renderDocument(document, {page: docs[pageId], site: docs.site, docs, vars: {$tracking: tracking}}, {
    page: pageId,
    path: page.path,
    isHome: pageId === 'home',
    escapeRcdata: true,
  });
  if (pageId === 'press') renderListing(document, docs.news);
  stripCmsAttributes(document);
  const head = document.head;
  if (tracking) {
    const cfg = document.createElement('script');
    cfg.setAttribute('type', 'application/json');
    cfg.setAttribute('id', 'cms-tracking');
    cfg.textContent = escapeJsonForScript(JSON.stringify(trackingConfig(docs.tracking)));
    head.appendChild(cfg);
    // A plain deferred script from public/, not a module: Vite then leaves it
    // out of the site bundles, so the approved JavaScript is unchanged and
    // shares no scope with the consent code.
    const css = document.createElement('link');
    css.setAttribute('rel', 'stylesheet');
    css.setAttribute('href', '/css/consent.css');
    head.appendChild(css);
    const js = document.createElement('script');
    js.setAttribute('src', '/js/consent.js');
    js.setAttribute('defer', '');
    head.appendChild(js);
  }
  if (release?.id != null) {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'cms-release');
    meta.setAttribute('content', String(release.id));
    head.appendChild(meta);
  }
  if (pageId === 'press' || pageId === 'insights') {
    const link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    link.setAttribute('href', `${origin}${page.path}`);
    head.appendChild(link);
    const og = document.createElement('meta');
    og.setAttribute('property', 'og:url');
    og.setAttribute('content', `${origin}${page.path}`);
    head.appendChild(og);
  }
  return document.toString();
}

/* One article's page, from the built Press page (its final HTML, with the
   hashed CSS and JS of the deploy). */
export function renderArticle(pressHtml, article, docs, {origin = SITE_ORIGIN} = {}) {
  const {document} = parseHTML(pressHtml);
  renderArticlePage(document, {article, articles: liveArticles(docs.news), press: docs.press, site: docs.site, origin, escapeRcdata: true});
  return document.toString();
}

export function renderSitemap(origin = SITE_ORIGIN, news = null) {
  const paths = [...Object.values(PAGES).map(p => p.path), ...renderSitemapPaths(news)];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map(p => `<url><loc>${origin}${p}</loc></url>`).join('')}</urlset>`;
}

const MEDIA_TYPES = {webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png', avif: 'image/avif', mp4: 'video/mp4'};

export function cmsPlugin({env = process.env} = {}) {
  let docs;
  let release;
  let mediaFiles = [];
  return {
    name: 'aringleb-cms',
    async buildStart() {
      const source = env.CMS_API_URL ? await loadRemoteContent(env.CMS_API_URL) : await loadLocalContent();
      release = source.release;
      docs = validateAll(source.docs);
      docs.news = publicNews(docs.news);
      const used = new Set();
      for (const id of DOC_IDS) for (const ref of collectMedia(docs[id])) if (MEDIA_PATH.test(ref)) used.add(ref);
      mediaFiles = [];
      if (used.size && !env.CMS_API_URL) throw new Error('Content references uploaded media but CMS_API_URL is not set');
      for (const path of used) {
        const res = await fetch(new URL(path, env.CMS_API_URL), {signal: AbortSignal.timeout(60000), redirect: 'error'});
        const ext = path.split('.').pop();
        if (!res.ok || !(res.headers.get('content-type') || '').startsWith(MEDIA_TYPES[ext])) throw new Error(`Could not download ${path} from the CMS (${res.status})`);
        mediaFiles.push({fileName: path.slice(1), source: new Uint8Array(await res.arrayBuffer())});
      }
    },
    transformIndexHtml: {
      order: 'pre',
      handler(html, context) {
        const pageId = pageByTemplate[context.path];
        if (!pageId) return html;
        if (!docs) throw new Error('CMS content was not loaded');
        return renderPage(html, pageId, docs, {release, origin: env.SITE_ORIGIN || SITE_ORIGIN});
      },
    },
    // 'post': the built HTML pages are in the bundle only after Vite's own
    // HTML plugin has run.
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const origin = env.SITE_ORIGIN || SITE_ORIGIN;
        for (const f of mediaFiles) this.emitFile({type: 'asset', fileName: f.fileName, source: f.source});
        this.emitFile({type: 'asset', fileName: 'sitemap.xml', source: renderSitemap(origin, docs.news)});
        const articles = liveArticles(docs.news);
        if (!articles.length) return;
        const press = bundle['press/index.html'];
        if (!press) throw new Error('The Press page is missing from the build; articles need it');
        const html = String(press.source);
        for (const a of articles) this.emitFile({type: 'asset', fileName: `${articlePath(a).slice(1)}index.html`, source: renderArticle(html, a, docs, {origin})});
      },
    },
  };
}
