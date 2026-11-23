/* Run SQL against the CMS database through wrangler (local or remote). */
import {spawnSync} from 'node:child_process';
import {writeFileSync, appendFileSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

export const cmsDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const sqlString = v => (v == null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);

export function target(argv = process.argv) {
  if (argv.includes('--remote')) return '--remote';
  if (argv.includes('--local')) return '--local';
  throw new Error('Say where: --local (this computer) or --remote (Cloudflare).');
}

export function runSql(sql, where, {json = false, persistTo} = {}) {
  // Batch mode (used by the test runner): collect the SQL in a file and
  // apply it later in one wrangler call, which is the slow part locally.
  if (process.env.CMS_SQL_OUT) {
    appendFileSync(process.env.CMS_SQL_OUT, `${sql}\n`);
    return '';
  }
  const dir = mkdtempSync(join(tmpdir(), 'aringleb-cms-'));
  const file = join(dir, 'q.sql');
  writeFileSync(file, sql);
  try {
    const args = ['wrangler', 'd1', 'execute', 'aringleb-cms', where, `--file=${file}`, '--yes'];
    if (json) args.push('--json');
    if (persistTo) args.push(`--persist-to=${persistTo}`);
    const r = spawnSync('npx', args, {cwd: cmsDir, encoding: 'utf8', shell: process.platform === 'win32'});
    if (r.status !== 0) throw new Error(`wrangler d1 execute failed:\n${r.stderr || r.stdout}`);
    return r.stdout;
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}
