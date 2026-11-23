#!/usr/bin/env node
/* End-to-end tests on this computer, in independent groups so they fit in
   little memory. Nothing here touches Cloudflare, Netlify or the live site.

     npm run test:e2e -- api        Worker security + storage, no browser
     npm run test:e2e -- editor     panel served "by Netlify" (local), passkey,
                                    visual editing, uploads, tracking
     npm run test:e2e -- publish    publish → rebuild → public site checks
     npm run test:e2e -- history    restore, phone layout
   Options: --fresh (new local database: production content + test accounts)

   Topology, as in production:
     http://localhost:8787  the CMS Worker (wrangler dev, local D1 + R2)
     http://localhost:4173  "Netlify": serves the site build (dist/, built
                            with the editor at /admin/) and proxies /api/* and
                            /media/* to the Worker, like the _redirects rules
     http://127.0.0.1:4180  the Netlify build hook stand-in (runs npm run build) */

import {spawn, spawnSync} from 'node:child_process';
import {existsSync, readFileSync, rmSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {cmsDir} from './d1.mjs';

const group = process.argv[2];
const GROUPS = ['api', 'editor', 'publish', 'history'];
if (!GROUPS.includes(group)) {
  console.error(`Usage: npm run test:e2e -- <${GROUPS.join('|')}> [--fresh]`);
  process.exit(1);
}
const artifacts = resolve(cmsDir, 'e2e/.artifacts');
mkdirSync(artifacts, {recursive: true});
const pointer = resolve(artifacts, 'state-current.txt');

const run = (cmd, args, env = {}) => {
  const r = spawnSync(cmd, args, {cwd: cmsDir, stdio: 'inherit', shell: process.platform === 'win32', env: {...process.env, ...env}});
  if (r.status !== 0) process.exit(r.status || 1);
};

const PW = 'Temporary-Local-Pass-2026';
let state = existsSync(pointer) ? readFileSync(pointer, 'utf8').trim() : null;
if (process.argv.includes('--fresh') || !state || !existsSync(resolve(cmsDir, state))) {
  // A new folder each time: deleting the old one can fail on Windows while
  // a previous workerd or a sync client still holds it.
  state = `e2e/.artifacts/state-${Date.now()}`;
  const persist = `--persist-to=${state}`;
  rmSync(resolve(artifacts, 'passkey-fernanda.json'), {force: true}); // belongs to the old database
  run('npx', ['wrangler', 'd1', 'migrations', 'apply', 'aringleb-cms', '--local', persist]);
  run('node', ['scripts/seed.mjs', '--local', persist]);
  run('node', ['scripts/user.mjs', 'create', '--email', 'lockout@example.test', '--name', 'Lockout Test', '--role', 'editor', '--local', persist], {CMS_NEW_PASSWORD: PW});
  for (const email of ['passkey@example.test', 'editor@example.test']) {
    run('node', ['scripts/user.mjs', 'invite', '--email', email, '--name', email === 'editor@example.test' ? 'Fernanda' : 'API Test', '--url', 'http://localhost:4173', '--local', persist],
      {CMS_INVITE_OUT: resolve(artifacts, `invite-${email}.txt`)});
  }
  writeFileSync(pointer, state);
}
const persist = `--persist-to=${state}`;

writeFileSync(resolve(cmsDir, '.dev.vars'), [
  'ALLOWED_ORIGINS=http://localhost:4173',
  'PASSWORD_LOGIN=on',
  'ALLOW_DEV_UPLOAD_SECRET=true',
  'MEDIA_QUOTA_MB=50',
  'DEPLOY_HOOK_URL=http://127.0.0.1:4180/build_hooks/e2etest',
  'ALLOW_TEST_DEPLOY_HOOK=true',
  'SITE_URL=http://localhost:4173/',
  '',
].join('\n'));

// Refuse to run against a leftover server: the readiness check below would
// otherwise talk to an old Worker with an old database.
for (const url of ['http://127.0.0.1:8787/', 'http://localhost:4173/', 'http://127.0.0.1:4180/']) {
  const busy = await fetch(url, {signal: AbortSignal.timeout(2000)}).then(() => true, () => false);
  if (busy) {
    console.error(`Something is already listening on ${url}. Stop the previous test run (or that program) and try again.`);
    process.exit(1);
  }
}

const worker = spawn('npx', ['wrangler', 'dev', '--local', '--port', '8787', '--ip', '127.0.0.1', persist], {cwd: cmsDir, shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe']});
let log = '';
worker.stdout.on('data', d => { log += d; });
worker.stderr.on('data', d => { log += d; });
let stopped = false;
const stop = () => {
  if (stopped) return;
  stopped = true;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(worker.pid), '/T', '/F'], {stdio: 'ignore'});
  else worker.kill('SIGTERM');
  rmSync(resolve(cmsDir, '.dev.vars'), {force: true});
  writeFileSync(resolve(artifacts, `worker-${group}.log`), log);
};
process.on('exit', stop);
process.on('SIGINT', () => process.exit(130));

for (let i = 0; i < 120; i++) {
  try {
    if ((await fetch('http://127.0.0.1:8787/api/public/release')).ok) break;
  } catch { /* not up yet */ }
  if (i === 119) { console.error(log); process.exit(1); }
  await new Promise(r => setTimeout(r, 1000));
}

const tests = spawnSync('node', ['--test', '--test-concurrency=1', '--test-timeout=600000', '--test-reporter=spec', `e2e/${group}.e2e.mjs`], {cwd: cmsDir, stdio: 'inherit', shell: process.platform === 'win32'});
// Exit explicitly: the pipes to the Worker would keep this process alive and
// leave the Worker running for the next group.
stop();
process.exit(tests.status ?? 1);
