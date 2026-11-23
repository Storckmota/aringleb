#!/usr/bin/env node
/* Builds the editor and everything it needs, for one of two hosts.

   --target worker   (default) into cms/worker/public, served by the Worker
                     itself. Used for local development and tests.
   --target netlify  into the site's own build output (--out dist), so the
                     editor is served by Netlify at aringleb.com/admin/ and
                     Netlify proxies /api/* and /media/* to the CMS Worker.
                     Runs after `vite build` (see package.json "build").
                     Skipped, with a note, when CMS_API_URL is not set.

   /admin/            the editor app, plus legacy-media.json (built-in photos)
   /admin/site/       the page templates, built by Vite with the site's own
                      CSS and JavaScript but NOT rendered: the bindings stay so
                      the editor can render drafts into them. ?static=1
                      behaviour is forced on so every section is visible.
   /assets/img|video  the site's original images and videos at the paths the
                      content refers to.
   _headers           editor security headers: a Content-Security-Policy that
                      allows only same-origin code and the site's own inline
                      scripts (by hash).
   _redirects         (netlify) the proxy rules to the CMS Worker. */

import {build} from 'vite';
import {createHash} from 'node:crypto';
import {readFile, writeFile, readdir, mkdir, copyFile, rm, stat, appendFile} from 'node:fs/promises';
import {resolve, join, relative, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseHTML} from 'linkedom';
import {sniff} from '../shared/image-meta.mjs';
import {PAGES} from '../shared/schema.mjs';

const cms = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const site = resolve(cms, '..');
const arg = name => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const target = arg('target') || 'worker';
if (!['worker', 'netlify'].includes(target)) throw new Error('--target must be worker or netlify');
const out = target === 'netlify' ? resolve(site, arg('out') || 'dist') : resolve(cms, 'worker/public');
const ADMIN = resolve(out, 'admin');
const TEMPLATES = resolve(out, 'admin/site');

let cmsOrigin = null;
if (target === 'netlify') {
  if (!process.env.CMS_API_URL) {
    console.log('CMS_API_URL is not set: the editor is not included in this build (the public site is unaffected).');
    process.exit(0);
  }
  const u = new URL(process.env.CMS_API_URL);
  if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error('CMS_API_URL must use https');
  cmsOrigin = u.origin;
}

const STATIC_TESTS = ['/[?&]static=1/.test(location.search)', '/[?&]static=1/.test(s)'];

function editorTemplates() {
  return {
    name: 'cms-editor-templates',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        let s = html;
        for (const t of STATIC_TESTS) s = s.split(t).join('true');
        if (s === html) throw new Error('Editor build: static-mode switch not found in a template');
        // Content decides images; keep Vite from bundling the template's
        // example files into the editor build.
        const {document} = parseHTML(s);
        for (const img of document.querySelectorAll('[data-cms-img]')) { img.removeAttribute('src'); img.removeAttribute('srcset'); }
        for (const src of document.querySelectorAll('source[data-cms-avif]')) src.removeAttribute('srcset');
        for (const l of document.querySelectorAll('link[data-cms-preload]')) { l.removeAttribute('href'); l.removeAttribute('imagesrcset'); }
        for (const m of document.querySelectorAll('meta[data-cms-attr]')) m.removeAttribute('content');
        return document.toString();
      },
    },
  };
}

async function filesIn(dir) {
  const entries = await readdir(dir, {withFileTypes: true}).catch(() => []);
  return (await Promise.all(entries.map(e => (e.isDirectory() ? filesIn(join(dir, e.name)) : [join(dir, e.name)])))).flat();
}

async function buildAdmin() {
  await build({
    configFile: false,
    root: resolve(cms, 'admin'),
    base: '/admin/',
    logLevel: 'warn',
    server: {fs: {allow: [site]}},
    build: {
      outDir: ADMIN,
      emptyOutDir: true,
      target: 'es2022',
      rollupOptions: {input: {index: resolve(cms, 'admin/index.html'), preview: resolve(cms, 'admin/preview.html')}},
    },
  });
}

async function buildSiteTemplates() {
  await build({
    configFile: false,
    root: site,
    base: '/admin/site/',
    publicDir: false,
    logLevel: 'warn',
    plugins: [editorTemplates()],
    build: {
      outDir: TEMPLATES,
      emptyOutDir: true,
      rollupOptions: {input: Object.fromEntries(Object.entries(PAGES).map(([id, p]) => [id, resolve(site, p.template)]))},
    },
  });
}

const WEB = /\.(webp|avif|jpg|jpeg|png)$/i;
const MAX_LEGACY_BYTES = 1.5 * 1024 * 1024;

async function copyOriginals() {
  const manifest = new Map();
  await mkdir(resolve(out, 'assets/img'), {recursive: true});
  for (const file of await filesIn(resolve(site, 'assets/img'))) {
    const name = relative(resolve(site, 'assets/img'), file).replace(/\\/g, '/');
    if (!WEB.test(name) || name.includes('/')) continue;
    const info = await stat(file);
    if (info.size > MAX_LEGACY_BYTES) continue; // source originals, not web files
    await copyFile(file, resolve(out, 'assets/img', name));
    const meta = sniff(await readFile(file));
    if (!meta?.width) continue;
    const m = /^(.*)-(\d+)\.(\w+)$/.exec(name);
    const base = m && Number(m[2]) === meta.width ? m[1] : name.replace(/\.\w+$/, '');
    if (!manifest.has(base)) manifest.set(base, {label: base, files: []});
    manifest.get(base).files.push({url: `/assets/img/${name}`, width: meta.width, height: meta.height, type: meta.type});
  }
  // On Netlify the videos are already in the site build (public/assets/video).
  if (target === 'worker') {
    await mkdir(resolve(out, 'assets/video'), {recursive: true});
    for (const file of await filesIn(resolve(site, 'public/assets/video'))) {
      await copyFile(file, resolve(out, 'assets/video', relative(resolve(site, 'public/assets/video'), file)));
    }
  }
  const entries = [...manifest.values()].map(({label, files}) => {
    const flat = files.filter(f => f.type !== 'image/avif').sort((a, b) => a.width - b.width);
    const avif = files.filter(f => f.type === 'image/avif').sort((a, b) => a.width - b.width);
    if (!flat.length) return null;
    const main = flat.find(f => f.width >= 1200) || flat.at(-1);
    const largest = flat.at(-1);
    return {
      label: label.replace(/[-_]+/g, ' '),
      src: main.url,
      width: largest.width,
      height: largest.height,
      srcset: flat.map(f => [f.url, f.width]),
      avif: avif.map(f => [f.url, f.width]),
    };
  }).filter(Boolean).sort((a, b) => a.label.localeCompare(b.label));
  await writeFile(resolve(ADMIN, 'legacy-media.json'), JSON.stringify(entries));
  return entries.length;
}

async function headers() {
  const hashes = new Set();
  for (const file of await filesIn(TEMPLATES)) {
    if (!file.endsWith('.html')) continue;
    const {document} = parseHTML(await readFile(file, 'utf8'));
    for (const s of document.querySelectorAll('script:not([src])')) {
      if (s.getAttribute('type') === 'application/json') continue;
      hashes.add(`'sha256-${createHash('sha256').update(s.textContent).digest('base64')}'`);
    }
  }
  // Upload parts go straight to the CMS Worker (see worker/src/media.mjs).
  const connect = cmsOrigin ? `'self' ${cmsOrigin}` : "'self'";
  const csp = [
    "default-src 'self'",
    `script-src 'self' ${[...hashes].join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self'",
    `connect-src ${connect}`,
    "frame-src 'self'",
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
  const common = [
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: same-origin',
    '  X-Robots-Tag: noindex, nofollow',
    '  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()',
  ];
  return [
    '# Editor headers, generated by cms/scripts/build-editor.mjs.',
    '/admin/*',
    `  Content-Security-Policy: ${csp}`,
    '  X-Frame-Options: SAMEORIGIN',
    '  Cross-Origin-Opener-Policy: same-origin',
    '  Cache-Control: no-cache',
    ...common,
    ...(target === 'worker' ? ['/assets/*', '  Cache-Control: public, max-age=86400', ...common] : []),
    '',
  ].join('\n');
}

if (target === 'worker') {
  await rm(out, {recursive: true, force: true});
  await mkdir(out, {recursive: true});
} else {
  await rm(ADMIN, {recursive: true, force: true});
}
await buildAdmin();
await buildSiteTemplates();
const legacy = await copyOriginals();
const headerText = await headers();
if (target === 'worker') {
  await writeFile(resolve(out, '_headers'), headerText);
} else {
  await appendFile(resolve(out, '_headers'), `\n${headerText}`);
  // Netlify proxies the API and uploaded media to the CMS Worker, so the
  // editor, its session cookie and the API share one origin. A static file
  // at the same path wins (no "!"): media already copied into this deploy
  // is served by Netlify itself.
  await appendFile(resolve(out, '_redirects'), [
    '# CMS (generated by cms/scripts/build-editor.mjs)',
    `/api/*    ${cmsOrigin}/api/:splat    200`,
    `/media/*  ${cmsOrigin}/media/:splat  200`,
    '',
  ].join('\n'));
}
console.log(`Editor built for ${target} into ${relative(site, out) || '.'}: admin app, ${Object.keys(PAGES).length} page templates, ${legacy} built-in images.`);
