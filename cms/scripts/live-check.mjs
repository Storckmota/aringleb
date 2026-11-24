#!/usr/bin/env node
/* Is the live aringleb.com still the version the CMS was seeded from?

   Downloads the six pages and the sitemap from https://aringleb.com and
   compares them byte for byte with the snapshot in cms/migration/production/
   (the source of cms/content/*.json, and so of the production database).
   Read-only: nothing is written anywhere.

     npm run check:live

   Exit 0: identical, the seeded content is the live content.
   Exit 1: something differs (or a page did not load). Stop and follow
   "Se o site no ar mudou" in cms/NETLIFY-CHECKLIST.md before going on.

   After the CMS goes live, the site is expected to differ from the snapshot
   (consent banner, cms-release tag). Then compare it with a local build of
   the same publication instead:

     CMS_API_URL=https://aringleb-cms.aringleb-cms.workers.dev npm run build
     npm run check:live -- --dist [--origin https://deploy-preview-N--site.netlify.app] */

import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

const argv = process.argv.slice(2);
const DIST = argv.includes('--dist');
const at = argv.indexOf('--origin');
const ORIGIN = String(at >= 0 ? argv[at + 1] : 'https://aringleb.com').replace(/\/+$/, '');
if (!/^https:\/\/[a-z0-9.-]+$/.test(ORIGIN)) throw new Error('--origin must be an https origin, e.g. https://aringleb.com');
const ROOT = resolve(import.meta.dirname, DIST ? '../../dist' : '../migration/production');
const FILES = DIST ? [
  ['index.html', '/'],
  ['press/index.html', '/press/'],
  ['insights/index.html', '/insights/'],
  ['opportunities/index.html', '/opportunities/'],
  ['contact/index.html', '/contact/'],
  ['cases/index.html', '/cases/'],
  ['sitemap.xml', '/sitemap.xml'],
] : [
  ['index.html', '/'],
  ['press.html', '/press/'],
  ['insights.html', '/insights/'],
  ['opportunities.html', '/opportunities/'],
  ['contact.html', '/contact/'],
  ['cases.html', '/cases/'],
  ['sitemap.xml', '/sitemap.xml'],
];
const WHAT = DIST ? 'the local build (dist/)' : 'the snapshot';

let differs = 0;
for (const [file, path] of FILES) {
  const [res, snap] = await Promise.all([
    fetch(`${ORIGIN}${path}`, {headers: {'Cache-Control': 'no-cache'}, signal: AbortSignal.timeout(20000)}),
    readFile(resolve(ROOT, file)),
  ]);
  const live = Buffer.from(await res.arrayBuffer());
  if (res.status !== 200) { differs++; console.log(`✗ ${path}: HTTP ${res.status}`); continue; }
  if (live.equals(snap)) console.log(`✓ ${path}: identical to ${WHAT}`);
  else { differs++; console.log(`✗ ${path}: differs (${live.length} bytes at ${ORIGIN}, ${snap.length} in ${WHAT})`); }
}
console.log(differs
  ? `\n${differs} difference(s) between ${ORIGIN} and ${WHAT}. Do not continue the session plan.`
  : `\n${ORIGIN} is exactly ${WHAT}.`);
process.exit(differs ? 1 : 0);
