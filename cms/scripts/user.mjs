#!/usr/bin/env node
/* Manage CMS sign-ins.

   npm run user -- invite   --email <client-email> --name "Fernanda" --remote [--url https://aringleb.com]
                            (creates the account if needed and prints a one-time link,
                             valid 72 hours, to set up a passkey — the production sign-in)
   npm run user -- create   --email alex@example.com --name "Alex" --role editor --remote
                            (password account; only usable where PASSWORD_LOGIN=on)
   npm run user -- password --email alex@example.com --remote      (set a new password)
   npm run user -- disable  --email alex@example.com --remote      (also signs them out)
   npm run user -- enable   --email alex@example.com --remote
   npm run user -- list --remote

   The password is typed at a hidden prompt (or CMS_NEW_PASSWORD for
   automated tests); it is hashed here and only the hash is sent to the
   database. Roles are recorded for the audit trail; both can edit, publish
   and set Tracking & Integrations (which only accepts validated IDs, never
   code). Accounts themselves are managed only here, never from the web. */

import {createInterface} from 'node:readline';
import {randomBytes, createHash} from 'node:crypto';
import {sqlString, target, runSql} from './d1.mjs';
import {hashPassword, passwordProblem} from '../worker/src/auth.mjs';

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = name => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const where = target(argv);
const persist = argv.find(a => a.startsWith('--persist-to='))?.split('=')[1];
const EMAIL = /^[^\s@<>()"',;:]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

function ask(question) {
  if (process.env.CMS_NEW_PASSWORD) return Promise.resolve(process.env.CMS_NEW_PASSWORD);
  return new Promise(res => {
    const rl = createInterface({input: process.stdin, output: process.stdout, terminal: true});
    rl._writeToOutput = s => { if (!s.includes(question)) rl.output.write('*'); else rl.output.write(s); };
    rl.question(question, answer => { rl.close(); process.stdout.write('\n'); res(answer); });
  });
}

async function newPassword(email) {
  const pw = await ask('New password (12+ characters): ');
  const problem = passwordProblem(pw, email);
  if (problem) throw new Error(problem);
  if (!process.env.CMS_NEW_PASSWORD && (await ask('Repeat the password: ')) !== pw) throw new Error('The passwords do not match.');
  return hashPassword(pw);
}

const email = (opt('email') || '').trim().toLowerCase();
if (cmd !== 'list' && !EMAIL.test(email)) throw new Error('Give a valid --email.');

if (cmd === 'invite') {
  const name = (opt('name') || email.split('@')[0]).replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 80);
  const role = opt('role') || 'editor';
  if (!['admin', 'editor'].includes(role)) throw new Error('--role must be editor or admin.');
  const base = (opt('url') || 'https://aringleb.com').replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9.-]+$|^http:\/\/localhost(:\d+)?$/.test(base)) throw new Error('--url must be the https origin of the editor, e.g. https://aringleb.com');
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest('hex');
  const t = new Date().toISOString();
  runSql(`INSERT INTO users (email, name, role, password_hash, password_disabled, created_at) VALUES (${sqlString(email)}, ${sqlString(name)}, ${sqlString(role)}, '', 1, ${sqlString(t)}) ON CONFLICT(email) DO NOTHING;
INSERT INTO invites (token_hash, user_id, expires_at, created_at) SELECT ${sqlString(hash)}, id, ${Date.now() + 72 * 3600 * 1000}, ${sqlString(t)} FROM users WHERE email = ${sqlString(email)};
INSERT INTO audit (at, action, detail) VALUES (${sqlString(t)}, 'invite', ${sqlString(email)});`, where, {persistTo: persist});
  const link = `${base}/admin/#/invite/${token}`;
  if (process.env.CMS_INVITE_OUT) (await import('node:fs')).writeFileSync(process.env.CMS_INVITE_OUT, link);
  console.log(`One-time sign-in setup link for ${email} (valid 72 hours):

  ${link}

Send it to them privately. Opening it on their phone or computer creates a passkey (Face ID, fingerprint, Windows Hello or a PIN).`);
} else if (cmd === 'create') {
  const name = (opt('name') || '').replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 80);
  const role = opt('role') || 'editor';
  if (!name) throw new Error('Give a --name.');
  if (!['admin', 'editor'].includes(role)) throw new Error('--role must be editor or admin.');
  const hash = await newPassword(email);
  runSql(`INSERT INTO users (email, name, role, password_hash, created_at) VALUES (${sqlString(email)}, ${sqlString(name)}, ${sqlString(role)}, ${sqlString(hash)}, ${sqlString(new Date().toISOString())});
INSERT INTO audit (at, action, detail) VALUES (${sqlString(new Date().toISOString())}, 'user.create', ${sqlString(`${email} (${role})`)});`, where, {persistTo: persist});
  console.log(`Created ${role} ${email}.`);
} else if (cmd === 'password') {
  const hash = await newPassword(email);
  runSql(`UPDATE users SET password_hash = ${sqlString(hash)} WHERE email = ${sqlString(email)};
DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ${sqlString(email)});
DELETE FROM login_attempts WHERE key = ${sqlString(`email:${email}`)};`, where, {persistTo: persist});
  console.log(`Password changed for ${email}; their open sessions were signed out.`);
} else if (cmd === 'disable' || cmd === 'enable') {
  runSql(`UPDATE users SET disabled = ${cmd === 'disable' ? 1 : 0} WHERE email = ${sqlString(email)};
${cmd === 'disable' ? `DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ${sqlString(email)});` : ''}`, where, {persistTo: persist});
  console.log(`${cmd === 'disable' ? 'Disabled' : 'Enabled'} ${email}.`);
} else if (cmd === 'list') {
  console.log(runSql('SELECT email, name, role, disabled, last_login_at FROM users ORDER BY email;', where, {persistTo: persist}));
} else {
  console.log('Usage: npm run user -- create|password|disable|enable|list --email … [--name …] [--role editor|admin] --local|--remote');
  process.exitCode = 1;
}
