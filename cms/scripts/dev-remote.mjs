#!/usr/bin/env node
/* The development Worker on Cloudflare, step by step. Run from cms/ after
   `npx wrangler login` (the official browser sign-in):

     node scripts/dev-remote.mjs check     account, D1 and R2 are the expected
                                          development resources (read-only)
     node scripts/dev-remote.mjs migrate   apply worker/migrations to the dev D1
     node scripts/dev-remote.mjs seed      load the site content (publication #1)
     node scripts/dev-remote.mjs deploy    build the editor, deploy aringleb-cms-dev
     node scripts/dev-remote.mjs secret    generate UPLOAD_SECRET and store it with
                                          `wrangler secret put` (never printed)
     node scripts/dev-remote.mjs invite    one-time link for a TEST identity
     node scripts/dev-remote.mjs ui        the editor at /admin/ in a browser (test identity)
     node scripts/dev-remote.mjs ops       restore-with-images check + CPU of the critical operations, repeated
     node scripts/dev-remote.mjs test      the "api" test group against the dev
                                          Worker, with `wrangler tail` recording
                                          every request's outcome (CPU limit)

   Everything targets [env.dev] in wrangler.toml. Nothing here can touch
   production: the top-level configuration has a placeholder database id. */

import {spawn, spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {resolve} from 'node:path';
import {cmsDir} from './d1.mjs';

const cmd = process.argv[2];
const artifacts = resolve(cmsDir, 'e2e/.artifacts');
mkdirSync(artifacts, {recursive: true});
const urlFile = resolve(artifacts, 'dev-worker-url.txt');
// Invites for the remote database, kept apart from the local test runs' ones.
const remoteInvites = resolve(artifacts, 'remote');
mkdirSync(remoteInvites, {recursive: true});

const toml = readFileSync(resolve(cmsDir, 'wrangler.toml'), 'utf8');
// The section header itself, at the start of a line: the file's opening
// comment also mentions "[env.dev]", and slicing from there would pick up
// the production values (database_name, name) before the dev ones.
const devStart = toml.search(/^\[env\.dev\]\s*$/m);
if (devStart < 0) throw new Error('wrangler.toml has no [env.dev] section');
const dev = toml.slice(devStart);
const pick = (re, label) => {
  const m = re.exec(dev);
  if (!m) throw new Error(`wrangler.toml [env.dev] has no ${label}`);
  return m[1];
};
const ACCOUNT = pick(/account_id = "([0-9a-f]{32})"/, 'account_id');
const DB_NAME = pick(/database_name = "([^"]+)"/, 'database_name');
const DB_ID = pick(/database_id = "([0-9a-f-]{36})"/, 'database_id');
const BUCKET = pick(/bucket_name = "([^"]+)"/, 'bucket_name');
const WORKER = pick(/name = "([^"]+)"/, 'name');

// The project's own wrangler, run by node without a shell: through cmd.exe
// (npx on Windows) a quoted --command argument is split at its spaces.
const WRANGLER_BIN = resolve(cmsDir, 'node_modules/wrangler/bin/wrangler.js');

function wrangler(args, {input, quiet = false} = {}) {
  const r = spawnSync(process.execPath, [WRANGLER_BIN, ...args], {
    cwd: cmsDir, encoding: 'utf8', input,
    env: {...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false'},
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  if (!quiet) process.stdout.write(out.replace(/[0-9a-f]{32}/g, m => (m === ACCOUNT ? '<account>' : m)));
  if (r.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(' ')} failed`);
  return out;
}

function check() {
  const who = wrangler(['whoami'], {quiet: true});
  if (/not authenticated/i.test(who)) throw new Error('Wrangler is not signed in on this computer. Run: npx wrangler login');
  if (!who.includes(ACCOUNT)) throw new Error('Wrangler is signed in, but not to the account in wrangler.toml [env.dev]. Stopping.');
  console.log(`✓ signed in to the expected Cloudflare account`);
  const list = JSON.parse(wrangler(['d1', 'list', '--json'], {quiet: true}));
  const db = list.find(d => d.name === DB_NAME);
  if (!db) throw new Error(`D1 database ${DB_NAME} not found in this account.`);
  if (db.uuid !== DB_ID) throw new Error(`D1 ${DB_NAME} has a different id than wrangler.toml. Stopping.`);
  console.log(`✓ D1 ${DB_NAME} exists with the configured id`);
  const buckets = wrangler(['r2', 'bucket', 'list'], {quiet: true});
  if (!new RegExp(`name:\\s+${BUCKET}\\b`).test(buckets)) throw new Error(`R2 bucket ${BUCKET} not found.`);
  console.log(`✓ R2 bucket ${BUCKET} exists`);
  const tables = JSON.parse(wrangler(['d1', 'execute', 'DB', '--env', 'dev', '--remote', '--json', '--command', "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' AND name != 'd1_migrations' ORDER BY name"], {quiet: true}));
  const names = tables[0].results.map(r => r.name);
  console.log(`  tables in ${DB_NAME}: ${names.length ? names.join(', ') : '(none)'}`);
  const ours = ['assets', 'audit', 'challenges', 'credentials', 'documents', 'invites', 'login_attempts', 'media_refs', 'releases', 'revisions', 'sessions', 'uploads', 'users'];
  const foreign = names.filter(n => !ours.includes(n));
  if (foreign.length) throw new Error(`${DB_NAME} contains tables this CMS does not create (${foreign.join(', ')}). Stopping rather than mixing data.`);
  wrangler(['d1', 'migrations', 'list', 'DB', '--env', 'dev', '--remote']);
  return names;
}

function workerUrl() {
  try { return readFileSync(urlFile, 'utf8').trim(); } catch { throw new Error('Deploy first (node scripts/dev-remote.mjs deploy).'); }
}

if (cmd === 'check') check();
else if (cmd === 'migrate') {
  check();
  wrangler(['d1', 'migrations', 'apply', 'DB', '--env', 'dev', '--remote']);
  check();
} else if (cmd === 'seed') {
  check();
  const r = spawnSync(process.execPath, ['scripts/seed.mjs', '--remote', '--env', 'dev'], {cwd: cmsDir, stdio: 'inherit'});
  if (r.status !== 0) process.exit(r.status || 1);
} else if (cmd === 'deploy') {
  check();
  const b = spawnSync(process.execPath, ['scripts/build-editor.mjs'], {cwd: cmsDir, stdio: 'inherit'});
  if (b.status !== 0) process.exit(b.status || 1);
  const out = wrangler(['deploy', '--env', 'dev']);
  const url = /https:\/\/[a-z0-9.-]+\.workers\.dev/.exec(out)?.[0];
  if (!url || !url.startsWith(`https://${WORKER}.`)) throw new Error('Deployed, but the workers.dev address was not found in the output.');
  writeFileSync(urlFile, url);
  console.log(`✓ ${WORKER} deployed: ${url}`);
} else if (cmd === 'secret') {
  // 48 random bytes, handed to wrangler on stdin; never printed or stored.
  wrangler(['secret', 'put', 'UPLOAD_SECRET', '--env', 'dev'], {input: randomBytes(48).toString('base64url')});
  wrangler(['secret', 'list', '--env', 'dev']);
} else if (cmd === 'invite') {
  const url = workerUrl();
  const r = spawnSync(process.execPath, ['scripts/user.mjs', 'invite', '--email', 'passkey@example.test', '--name', 'API Test', '--url', url, '--remote', '--env', 'dev'],
    {cwd: cmsDir, stdio: ['ignore', 'ignore', 'inherit'], env: {...process.env, CMS_INVITE_OUT: resolve(remoteInvites, 'invite-passkey@example.test.txt')}});
  if (r.status !== 0) process.exit(r.status || 1);
  console.log('✓ test invite created (stored in e2e/.artifacts, not printed)');
} else if (cmd === 'ui') {
  // The editor the dev Worker serves at /admin/, in a real browser, signed in
  // as a TEST identity with a fresh one-time invite.
  const url = workerUrl();
  const email = 'admin-ui@example.test';
  const r = spawnSync(process.execPath, ['scripts/user.mjs', 'invite', '--email', email, '--name', 'Admin UI Test', '--url', url, '--remote', '--env', 'dev'],
    {cwd: cmsDir, stdio: ['ignore', 'ignore', 'inherit'], env: {...process.env, CMS_INVITE_OUT: resolve(remoteInvites, `invite-${email}.txt`)}});
  if (r.status !== 0) process.exit(r.status || 1);
  const t = spawnSync(process.execPath, ['--test', '--test-reporter=spec', '--test-concurrency=1', 'e2e/remote-admin.e2e.mjs'], {cwd: cmsDir, stdio: 'inherit', env: {...process.env, CMS_E2E_WORKER: url, CMS_E2E_INVITES: remoteInvites}});
  process.exit(t.status ?? 1);
} else if (cmd === 'test') {
  process.exit(await withTail('e2e/api.e2e.mjs', {CMS_E2E_PANEL: workerUrl()}, 'dev-tail-outcomes.json'));
} else if (cmd === 'ops') {
  // History (restoring a publication brings its images back) and the CPU of
  // the near-limit operations, repeated, as a TEST identity.
  const url = workerUrl();
  const email = 'ops@example.test';
  const r = spawnSync(process.execPath, ['scripts/user.mjs', 'invite', '--email', email, '--name', 'Ops Test', '--url', url, '--remote', '--env', 'dev'],
    {cwd: cmsDir, stdio: ['ignore', 'ignore', 'inherit'], env: {...process.env, CMS_INVITE_OUT: resolve(remoteInvites, `invite-${email}.txt`)}});
  if (r.status !== 0) process.exit(r.status || 1);
  process.exit(await withTail('e2e/remote-ops.e2e.mjs', {}, 'dev-tail-ops.json'));
} else {
  console.log('Usage: node scripts/dev-remote.mjs check|migrate|seed|deploy|secret|invite|test|ui|ops');
  process.exit(1);
}

/* Run a test file against the dev Worker while `wrangler tail` records every
   request's outcome and the CPU time Cloudflare measured for it. On Workers
   Free a request over the CPU limit ends as "exceededCpu" (error 1102). */
async function withTail(testFile, env, outName) {
  const url = workerUrl();
  const tail = spawn(process.execPath, [WRANGLER_BIN, 'tail', '--env', 'dev', '--format', 'json'], {cwd: cmsDir, stdio: ['ignore', 'pipe', 'ignore']});
  let buf = '';
  tail.stdout.on('data', d => { buf += d; });
  await new Promise(r => setTimeout(r, 8000)); // let the tail connect
  const t = spawnSync(process.execPath, ['--test', '--test-reporter=spec', '--test-concurrency=1', testFile], {cwd: cmsDir, stdio: 'inherit', env: {...process.env, CMS_E2E_WORKER: url, CMS_E2E_INVITES: remoteInvites, ...env}});
  await new Promise(r => setTimeout(r, 8000)); // late events
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(tail.pid), '/T', '/F'], {stdio: 'ignore'});
  else tail.kill();
  const events = [];
  for (const chunk of buf.split(/\n(?=\{)/)) {
    try { events.push(JSON.parse(chunk)); } catch { /* partial line */ }
  }
  const outcomes = {};
  for (const e of events) outcomes[e.outcome] = (outcomes[e.outcome] || 0) + 1;
  // Per request, heaviest first; ids in paths folded so routes group together.
  const cpu = events.filter(e => typeof e.cpuTime === 'number')
    .map(e => ({cpuMs: e.cpuTime, wallMs: e.wallTime, method: e.event?.request?.method,
      path: e.event?.request?.url ? new URL(e.event.request.url).pathname.replace(/[a-f0-9]{32}/g, ':id').replace(/\/\d+(?=\/|$)/g, '/:n') : '?', outcome: e.outcome}))
    .sort((a, b) => b.cpuMs - a.cpuMs);
  const routes = {};
  for (const c of cpu) (routes[`${c.method} ${c.path}`] ||= []).push(c.cpuMs);
  const byRoute = Object.entries(routes).map(([route, ms]) => {
    ms.sort((a, b) => a - b);
    return {route, n: ms.length, min: ms[0], median: ms[Math.floor(ms.length / 2)], max: ms.at(-1)};
  }).sort((a, b) => b.max - a.max);
  writeFileSync(resolve(artifacts, outName), JSON.stringify({outcomes, events: events.length, byRoute, cpu}, null, 2));
  console.log(`\nRequests seen by wrangler tail: ${events.length}; outcomes: ${JSON.stringify(outcomes)}`);
  if (cpu.length) {
    const ms = cpu.map(c => c.cpuMs).sort((a, b) => a - b);
    const q = p => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))];
    console.log(`CPU per request (Cloudflare-measured, ${cpu.length} requests): median ${q(0.5)} ms, p95 ${q(0.95)} ms, max ${ms.at(-1)} ms`);
    console.log('  n   min  med  max  route');
    for (const r of byRoute.slice(0, 12)) console.log(`  ${String(r.n).padStart(2)}  ${String(r.min).padStart(3)}  ${String(r.median).padStart(3)}  ${String(r.max).padStart(3)}  ${r.route}`);
  }
  if (outcomes.exceededCpu) console.log('✗ some requests exceeded the CPU limit');
  return t.status ?? 1;
}
