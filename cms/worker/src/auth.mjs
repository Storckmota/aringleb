/* Authentication, sessions and request protection.

   - Passwords: PBKDF2-SHA256, 100 000 iterations (the Workers maximum),
     16-byte random salt, compared in constant time.
   - Sessions: 32 random bytes in an HttpOnly, Secure, SameSite=Strict
     __Host- cookie; only SHA-256(token) is stored. 12 h idle timeout,
     7 days absolute.
   - CSRF: every state-changing API call must send the per-session token in
     X-CSRF-Token and come from this origin (Origin / Sec-Fetch-Site).
   - Brute force: 5 failed sign-ins per e-mail and 30 per IP in 15 minutes,
     then a lock until the window passes. Messages never reveal whether an
     e-mail exists. */

import {HttpError, json, readJson, now, audit} from './http.mjs';
import {isAllowedOrigin, passwordLoginEnabled, isDevelopment} from './config.mjs';

export const COOKIE = '__Host-aringleb_cms';
const ITERATIONS = 100000;
const IDLE_MS = 12 * 3600 * 1000;
const ABSOLUTE_MS = 7 * 24 * 3600 * 1000;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_EMAIL = 5;
const MAX_PER_IP = 30;

const enc = new TextEncoder();
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const hex = bytes => [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, '0')).join('');

export function randomToken(n = 32) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256Hex(text) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-256', salt, iterations}, key, 256));
}

export async function hashPassword(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  return `pbkdf2-sha256$${ITERATIONS}$${b64(salt)}$${b64(await pbkdf2(password, salt, ITERATIONS))}`;
}

function equal(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function verifyPassword(password, stored) {
  const [scheme, iter, salt, hash] = String(stored).split('$');
  if (scheme !== 'pbkdf2-sha256' || !salt || !hash) return false;
  const n = Number(iter);
  if (!Number.isInteger(n) || n < 10000 || n > ITERATIONS) return false;
  return equal(await pbkdf2(password, unb64(salt), n), unb64(hash));
}

// A real hash of a random password, so unknown e-mails cost the same time.
let dummyHash = null;
async function dummy() {
  dummyHash ??= await hashPassword(randomToken(12));
  return dummyHash;
}

export function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || 'local';
}

function cookieValue(request) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return null;
}

function sessionCookie(token, maxAgeSeconds) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}

async function tooMany(env, key, max) {
  const row = await env.DB.prepare('SELECT count, window_start FROM login_attempts WHERE key = ?').bind(key).first();
  if (!row) return 0;
  if (Date.now() - row.window_start > WINDOW_MS) return 0;
  return row.count >= max ? Math.ceil((row.window_start + WINDOW_MS - Date.now()) / 60000) : 0;
}

export async function rateLimit(env, key, max) {
  const wait = await tooMany(env, key, max);
  if (wait) throw new HttpError(429, `Too many attempts. Please wait ${wait} minute${wait === 1 ? '' : 's'} and try again.`);
}

export async function clearFailures(env, key) {
  await env.DB.prepare('DELETE FROM login_attempts WHERE key = ?').bind(key).run();
}

export async function recordFailure(env, key) {
  const t = Date.now();
  await env.DB.prepare(`INSERT INTO login_attempts (key, count, window_start) VALUES (?, 1, ?)
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN ? - window_start > ? THEN 1 ELSE count + 1 END,
      window_start = CASE WHEN ? - window_start > ? THEN ? ELSE window_start END`)
    .bind(key, t, t, WINDOW_MS, t, WINDOW_MS, t).run();
}

/* Same-origin check for anything that changes state. The editor on the
   Netlify site reaches the API through Netlify's proxy, so its origin
   (ALLOWED_ORIGINS) counts as ours. */
export function assertSameOrigin(request, env = {}) {
  const origin = request.headers.get('Origin');
  const site = request.headers.get('Sec-Fetch-Site');
  if (origin && !isAllowedOrigin(env, request, origin)) throw new HttpError(403, 'Cross-site request refused.');
  if (!origin && site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'Cross-site request refused.');
}

export async function login(request, env) {
  if (!passwordLoginEnabled(env)) throw new HttpError(403, 'Password sign-in is turned off. Use your passkey.');
  assertSameOrigin(request, env);
  const body = await readJson(request, 4096);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase().slice(0, 200) : '';
  const password = typeof body.password === 'string' ? body.password.slice(0, 500) : '';
  const ip = clientIp(request);
  const ipKey = `ip:${ip}`;
  const emailKey = `email:${email}`;
  const wait = Math.max(await tooMany(env, ipKey, MAX_PER_IP), await tooMany(env, emailKey, MAX_PER_EMAIL));
  if (wait) throw new HttpError(429, `Too many attempts. Please wait ${wait} minute${wait === 1 ? '' : 's'} and try again.`);

  const user = email ? await env.DB.prepare('SELECT id, email, name, role, password_hash, disabled FROM users WHERE email = ?').bind(email).first() : null;
  const ok = await verifyPassword(password, user ? user.password_hash : await dummy());
  if (!user || !ok || user.disabled) {
    await recordFailure(env, ipKey);
    if (email) await recordFailure(env, emailKey);
    await audit(env, user?.id, 'login.failed', `ip=${ip}`);
    throw new HttpError(401, 'That e-mail and password do not match.');
  }
  await clearFailures(env, emailKey);
  await audit(env, user.id, 'login', `ip=${ip}`);
  return createSession(request, env, user);
}

/* Issue a session for a verified user (password or passkey). */
export async function createSession(request, env, user) {
  const ip = clientIp(request);
  const token = randomToken(32);
  const csrf = randomToken(24);
  const t = Date.now();
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, csrf, created_at, expires_at, last_seen, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(await sha256Hex(token), user.id, csrf, t, t + ABSOLUTE_MS, t, ip, (request.headers.get('User-Agent') || '').slice(0, 200)).run();
  await env.DB.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(now(), user.id).run();
  // Housekeeping: expired sessions of this user.
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND (expires_at < ? OR last_seen < ?)').bind(user.id, t, t - IDLE_MS).run();
  return json({user: publicUser(user), csrf}, 200, {'Set-Cookie': sessionCookie(token, ABSOLUTE_MS / 1000)});
}

export function publicUser(u) {
  return {id: u.id, email: u.email, name: u.name, role: u.role};
}

/* Resolve the session for a request; null when signed out. */
export async function getSession(request, env) {
  const token = cookieValue(request);
  if (!token || token.length > 100) return null;
  const hash = await sha256Hex(token);
  const row = await env.DB.prepare(`SELECT s.token_hash, s.csrf, s.expires_at, s.last_seen, u.id, u.email, u.name, u.role, u.disabled
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).bind(hash).first();
  if (!row) return null;
  const t = Date.now();
  if (row.disabled || row.expires_at < t || row.last_seen < t - IDLE_MS) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(hash).run();
    return null;
  }
  if (t - row.last_seen > 60000) await env.DB.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').bind(t, hash).run();
  return {tokenHash: hash, csrf: row.csrf, user: publicUser(row)};
}

/* Gate for every /api route except login and the public release. */
export async function requireSession(request, env, {write = request.method !== 'GET' && request.method !== 'HEAD'} = {}) {
  const session = await getSession(request, env);
  if (!session) throw new HttpError(401, 'Please sign in again.', {signedOut: true});
  if (write) {
    assertSameOrigin(request, env);
    const sent = request.headers.get('X-CSRF-Token') || '';
    if (!equal(enc.encode(sent), enc.encode(session.csrf))) throw new HttpError(403, 'This page is out of date. Please reload it.');
  }
  return session;
}

export async function logout(request, env) {
  const session = await requireSession(request, env, {write: true});
  await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(session.tokenHash).run();
  await audit(env, session.user.id, 'logout');
  return json({ok: true}, 200, {'Set-Cookie': sessionCookie('', 0)});
}

export async function me(request, env) {
  const session = await getSession(request, env);
  if (!session) throw new HttpError(401, 'Not signed in.', {signedOut: true, passwordLogin: passwordLoginEnabled(env), environment: isDevelopment(env) ? 'development' : 'production'});
  return json({user: session.user, csrf: session.csrf, passwordLogin: passwordLoginEnabled(env), uploadBase: new URL(request.url).origin, environment: isDevelopment(env) ? 'development' : 'production'});
}

export async function changePassword(request, env) {
  if (!passwordLoginEnabled(env)) throw new HttpError(403, 'Password sign-in is turned off.');
  const session = await requireSession(request, env);
  const body = await readJson(request, 4096);
  const row = await env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(session.user.id).first();
  if (!(await verifyPassword(String(body.current || ''), row.password_hash))) throw new HttpError(400, 'Your current password is not correct.');
  const next = String(body.next || '');
  const problem = passwordProblem(next, session.user.email);
  if (problem) throw new HttpError(400, problem);
  await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(next), session.user.id).run();
  // Sign out every other session of this user.
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(session.user.id, session.tokenHash).run();
  await audit(env, session.user.id, 'password.changed');
  return json({ok: true});
}

export function passwordProblem(pw, email = '') {
  if (pw.length < 12) return 'Use at least 12 characters.';
  if (pw.length > 200) return 'That password is too long.';
  if (email && pw.toLowerCase().includes(email.split('@')[0].toLowerCase())) return 'Do not use your e-mail name in the password.';
  if (new Set(pw).size < 5) return 'That password is too easy to guess.';
  return null;
}
