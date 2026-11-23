#!/usr/bin/env node
/* Load the migrated production content (cms/content/*.json) into the CMS
   database and record it as publication #1, "Migrated from production".

   Safe to run more than once: documents that already exist are left alone
   and the first release is only created when there is none, so this can
   never overwrite what the client has edited.

     npm run seed:local     (this computer, for development and tests)
     npm run seed:remote    (Cloudflare, once, right after the first deploy) */

import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {cmsDir, sqlString, target, runSql} from './d1.mjs';
import {DOC_IDS} from '../shared/schema.mjs';
import {validateDoc} from '../shared/validate.mjs';

const where = target();
const persist = process.argv.find(a => a.startsWith('--persist-to='))?.split('=')[1];
const t = new Date().toISOString();
const docs = {};
const revs = {};
for (const id of DOC_IDS) {
  const raw = JSON.parse(readFileSync(resolve(cmsDir, 'content', `${id}.json`), 'utf8'));
  const {value, errors} = validateDoc(id, raw, {mode: 'publish'});
  if (errors.length) throw new Error(`cms/content/${id}.json does not validate: ${errors[0].path} ${errors[0].message}`);
  docs[id] = value;
  revs[id] = 1;
}

const sql = [
  ...DOC_IDS.map(id => `INSERT OR IGNORE INTO documents (id, data, rev, updated_at, updated_by) VALUES (${sqlString(id)}, ${sqlString(JSON.stringify(docs[id]))}, 1, ${sqlString(t)}, NULL);`),
  `INSERT INTO releases (data, revs, note, created_at, created_by, deploy_status, deploy_detail)
     SELECT ${sqlString(JSON.stringify(docs))}, ${sqlString(JSON.stringify(revs))}, 'Migrated from production (aringleb.com, 2026-11-23)', ${sqlString(t)}, NULL, 'seed', 'Matches the site that was live when the CMS was set up.'
     WHERE NOT EXISTS (SELECT 1 FROM releases);`,
  `INSERT INTO audit (at, user_id, action, detail) VALUES (${sqlString(t)}, NULL, 'seed', 'cms/content loaded (existing documents kept)');`,
].join('\n');

runSql(sql, where, {persistTo: persist});
console.log(`Seeded ${where === '--remote' ? 'Cloudflare' : 'local'} database: ${DOC_IDS.length} documents (existing ones kept), publication #1 if none existed.`);
