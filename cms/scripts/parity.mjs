#!/usr/bin/env node
/* Parity check: does the CMS-rendered build say exactly what production says?

   Compares dist/<page>/index.html (built from CMS content) with the
   production snapshot in cms/migration/production/. Both are parsed and
   normalised the same way so that only meaningful differences remain:
     - comments and whitespace-only formatting are ignored;
     - attributes are compared as a sorted set;
     - links are resolved against the page URL ("press/" on / is "/press/");
     - hashed asset names are reduced to their base name;
     - script/stylesheet tags are ignored (bundles are compared by the build);
     - the tracking tag is ignored on purpose: production hard-codes the
       Google Ads tag without consent; the CMS moves the same ID behind the
       consent banner (cms/content/tracking.json).
   Exit code 1 and a readable list of differences when anything else differs. */

import {readFile} from 'node:fs/promises';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseHTML} from 'linkedom';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
export const PAGES = [
  ['index', '/', 'dist/index.html'],
  ['press', '/press/', 'dist/press/index.html'],
  ['insights', '/insights/', 'dist/insights/index.html'],
  ['opportunities', '/opportunities/', 'dist/opportunities/index.html'],
  ['contact', '/contact/', 'dist/contact/index.html'],
  ['cases', '/cases/', 'dist/cases/index.html'],
];

const URL_ATTRS = new Set(['href', 'src', 'content', 'data-video-src', 'srcset', 'imagesrcset']);

function normAsset(v) {
  return v.replace(/\/assets\/(?:img\/|video\/|fonts\/)?([A-Za-z0-9_.-]+?)(?:-[A-Za-z0-9_-]{8})?\.(webp|avif|jpg|jpeg|png|mp4|woff2)\b/g, '/assets/$1.$2');
}

function normUrl(v, base) {
  if (!v || /^(data:|mailto:|tel:|https?:)/.test(v)) return normAsset(v);
  try { return normAsset(new URL(v, `https://aringleb.com${base}`).pathname + new URL(v, `https://aringleb.com${base}`).hash); } catch { return v; }
}

export function normalise(html, base) {
  const {document} = parseHTML(html);
  // Drop what the comparison deliberately ignores.
  for (const el of [...document.querySelectorAll('script[src], link[rel="stylesheet"], link[rel="modulepreload"], script#cms-tracking, meta[name="cms-release"], button.footer-cookie')]) el.remove();
  for (const el of [...document.querySelectorAll('script:not([src])')]) if (/gtag\(|dataLayer/.test(el.textContent)) el.remove();
  const lines = [];
  const walk = (node, depth) => {
    // Parsers split text at entities ("Let" "’" "s"); adjacent text, also
    // across comments, is one run for comparison purposes.
    let run = '';
    const flush = () => {
      const t = run.replace(/\s+/g, ' ').trim();
      if (t) lines.push(`${'  '.repeat(depth)}"${t}"`);
      run = '';
    };
    for (const child of node.childNodes) {
      if (child.nodeType === 8) continue;
      if (child.nodeType === 3) { run += child.nodeValue; continue; }
      if (child.nodeType !== 1) continue;
      flush();
      const attrs = child.getAttributeNames().sort().map(name => {
        let v = child.getAttribute(name);
        if (name === 'srcset' || name === 'imagesrcset') v = v.split(',').map(p => p.trim().split(/\s+/)).map(([u, w]) => `${normUrl(u, base)} ${w}`).join(', ');
        else if (URL_ATTRS.has(name) && !(name === 'content' && child.tagName === 'META' && !/og:image/.test(child.getAttribute('property') || ''))) v = normUrl(v, base);
        return `${name}="${v.replace(/\s+/g, ' ').trim()}"`;
      });
      lines.push(`${'  '.repeat(depth)}<${child.tagName.toLowerCase()}${attrs.length ? ' ' + attrs.join(' ') : ''}>`);
      walk(child.tagName === 'TEMPLATE' && child.content ? child.content : child, depth + 1);
    }
    flush();
  };
  walk(document, 0);
  return lines;
}

function diffLines(a, b, max = 40) {
  // Small LCS-free diff: report the first divergences with context.
  const out = [];
  let i = 0, j = 0;
  while ((i < a.length || j < b.length) && out.length < max) {
    if (a[i] === b[j]) { i++; j++; continue; }
    const ahead = b.indexOf(a[i], j);
    const back = a.indexOf(b[j], i);
    if (ahead !== -1 && (back === -1 || ahead - j <= back - i)) { while (j < ahead) out.push(`+ ${b[j++]}`); }
    else if (back !== -1) { while (i < back) out.push(`- ${a[i++]}`); }
    else { out.push(`- ${a[i++] ?? ''}`); out.push(`+ ${b[j++] ?? ''}`); }
  }
  return out;
}

export async function checkParity() {
  const results = [];
  for (const [name, base, built] of PAGES) {
    const prod = normalise(await readFile(resolve(root, 'cms/migration/production', `${name}.html`), 'utf8'), base);
    const ours = normalise(await readFile(resolve(root, built), 'utf8'), base);
    results.push({name, diff: prod.join('\n') === ours.join('\n') ? [] : diffLines(prod, ours)});
  }
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const results = await checkParity();
  let bad = 0;
  for (const {name, diff} of results) {
    if (!diff.length) { console.log(`✓ ${name}: identical to production`); continue; }
    bad++;
    console.log(`✗ ${name}: differs from production (- production, + CMS build)`);
    for (const line of diff) console.log(`    ${line}`);
  }
  process.exitCode = bad ? 1 : 0;
}
