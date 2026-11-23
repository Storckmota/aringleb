/* Passkey (WebAuthn) sign-in.

   Why passkeys: verifying a passkey is one signature check (~0.2 ms of CPU),
   so strong sign-in fits the Workers Free 10 ms limit without weakening
   password hashing. Passkeys cannot be phished or reused on another site,
   and the device's own lock (Face ID, Touch ID, Windows Hello, a PIN) is
   required on every sign-in (user verification).

   Accounts get their first passkey through a one-time invite link created
   with `npm run user -- invite`. Signed-in users can create a link to add
   another device. Attestation is "none": the server trusts the browser to
   report the new public key, as virtually all sites do; every later sign-in
   is verified against that key.

   Checked on registration: invite, single-use challenge, origin, RP ID hash,
   user present + verified flags, credential id inside authenticator data.
   Checked on sign-in: single-use challenge, origin, RP ID hash, flags,
   signature over authenticatorData || SHA-256(clientDataJSON), and that the
   signature counter never goes backwards (a cloned key). */

import {HttpError, json, readJson, now, audit} from './http.mjs';
import {sha256Hex, randomToken, createSession, requireSession, rateLimit, recordFailure, clearFailures, clientIp} from './auth.mjs';
import {isAllowedOrigin} from './config.mjs';

const enc = new TextEncoder();
const dec = new TextDecoder();
const CHALLENGE_TTL = 5 * 60 * 1000;
const INVITE_TTL = 72 * 3600 * 1000;

export const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export function unb64url(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s) || s.length > 4096) throw new HttpError(400, 'Malformed passkey data.');
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  return Uint8Array.from(atob(pad), c => c.charCodeAt(0));
}
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const sha256 = async data => new Uint8Array(await crypto.subtle.digest('SHA-256', data));
const equalBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

function requestOrigin(env, request) {
  const origin = request.headers.get('Origin');
  if (!isAllowedOrigin(env, request, origin)) throw new HttpError(403, 'This sign-in page is not allowed to use the CMS.');
  return origin;
}
const rpIdOf = origin => new URL(origin).hostname;

async function newChallenge(env, kind, userId) {
  const id = randomToken(16);
  const challenge = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const t = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM challenges WHERE expires_at < ?').bind(t),
    env.DB.prepare('INSERT INTO challenges (id, challenge, kind, user_id, expires_at) VALUES (?, ?, ?, ?, ?)').bind(id, challenge, kind, userId ?? null, t + CHALLENGE_TTL),
  ]);
  return {id, challenge};
}

/* Single use: the row is deleted whether or not verification succeeds. */
async function takeChallenge(env, id, kind) {
  if (typeof id !== 'string' || id.length > 64) throw new HttpError(400, 'Malformed passkey data.');
  const row = await env.DB.prepare('DELETE FROM challenges WHERE id = ? RETURNING challenge, kind, user_id, expires_at').bind(id).first();
  if (!row || row.kind !== kind || row.expires_at < Date.now()) throw new HttpError(400, 'That took too long. Please try again.');
  return row;
}

export function parseAuthData(bytes, {attested = false} = {}) {
  if (bytes.length < 37) throw new HttpError(400, 'Malformed passkey data.');
  const flags = bytes[32];
  const out = {
    rpIdHash: bytes.slice(0, 32),
    userPresent: Boolean(flags & 0x01),
    userVerified: Boolean(flags & 0x04),
    attestedData: Boolean(flags & 0x40),
    signCount: ((bytes[33] << 24) >>> 0) + (bytes[34] << 16) + (bytes[35] << 8) + bytes[36],
  };
  if (attested) {
    if (!out.attestedData || bytes.length < 55) throw new HttpError(400, 'The passkey did not include its credential.');
    const len = (bytes[53] << 8) + bytes[54];
    if (len < 16 || len > 1023 || bytes.length < 55 + len) throw new HttpError(400, 'Malformed passkey data.');
    out.credentialId = bytes.slice(55, 55 + len);
  }
  return out;
}

function checkClientData(raw, {type, challenge, origin}) {
  let data;
  try { data = JSON.parse(dec.decode(raw)); } catch { throw new HttpError(400, 'Malformed passkey data.'); }
  if (data.type !== type) throw new HttpError(400, 'Unexpected passkey response.');
  if (data.challenge !== challenge) throw new HttpError(400, 'That took too long or was answered twice. Please try again.');
  if (data.origin !== origin) throw new HttpError(403, 'This passkey response came from another site.');
  if (data.crossOrigin === true) throw new HttpError(403, 'Passkeys cannot be used inside another site.');
  return data;
}

/* ES256 signatures arrive DER-encoded; WebCrypto wants raw r||s. */
export function derToRaw(der) {
  if (der[0] !== 0x30) throw new HttpError(400, 'Malformed signature.');
  let i = 2;
  if (der[1] & 0x80) i = 2 + (der[1] & 0x7f);
  const part = () => {
    if (der[i] !== 0x02) throw new HttpError(400, 'Malformed signature.');
    const len = der[i + 1];
    let v = der.slice(i + 2, i + 2 + len);
    i += 2 + len;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    if (v.length > 32) throw new HttpError(400, 'Malformed signature.');
    const out = new Uint8Array(32);
    out.set(v, 32 - v.length);
    return out;
  };
  const r = part();
  const s = part();
  const raw = new Uint8Array(64);
  raw.set(r, 0);
  raw.set(s, 32);
  return raw;
}

const ALGS = {
  [-7]: {import: {name: 'ECDSA', namedCurve: 'P-256'}, verify: {name: 'ECDSA', hash: 'SHA-256'}, der: true},
  [-257]: {import: {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'}, verify: {name: 'RSASSA-PKCS1-v1_5'}, der: false},
};

export async function verifySignature(alg, spki, data, signature) {
  const a = ALGS[alg];
  if (!a) return false;
  const key = await crypto.subtle.importKey('spki', spki, a.import, false, ['verify']);
  return crypto.subtle.verify(a.verify, key, a.der ? derToRaw(signature) : signature, data);
}

/* ------------------------------------------------------------ registration */

async function inviteFor(env, token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw new HttpError(400, 'This link is not valid.');
  const row = await env.DB.prepare(`SELECT i.token_hash, i.expires_at, i.used_at, u.id, u.email, u.name, u.role, u.disabled
    FROM invites i JOIN users u ON u.id = i.user_id WHERE i.token_hash = ?`).bind(await sha256Hex(token)).first();
  if (!row || row.used_at || row.expires_at < Date.now() || row.disabled) throw new HttpError(410, 'This link has expired or was already used. Ask your website administrator for a new one.');
  return row;
}

export async function registerOptions(request, env) {
  const origin = requestOrigin(env, request);
  const body = await readJson(request, 4096);
  const invite = await inviteFor(env, body.token);
  const {id, challenge} = await newChallenge(env, 'register', invite.id);
  const {results} = await env.DB.prepare('SELECT id FROM credentials WHERE user_id = ?').bind(invite.id).all();
  return json({
    challengeId: id,
    email: invite.email,
    publicKey: {
      challenge,
      rp: {name: 'Aringleb website editor', id: rpIdOf(origin)},
      user: {id: b64url(enc.encode(`aringleb-cms-user-${invite.id}`)), name: invite.email, displayName: invite.name},
      pubKeyCredParams: [{type: 'public-key', alg: -7}, {type: 'public-key', alg: -257}],
      timeout: 180000,
      attestation: 'none',
      authenticatorSelection: {residentKey: 'required', requireResidentKey: true, userVerification: 'required'},
      excludeCredentials: results.map(r => ({type: 'public-key', id: r.id})),
    },
  });
}

export async function registerVerify(request, env) {
  const origin = requestOrigin(env, request);
  const body = await readJson(request, 16384);
  const invite = await inviteFor(env, body.token);
  const ch = await takeChallenge(env, body.challengeId, 'register');
  if (ch.user_id !== invite.id) throw new HttpError(400, 'Please start again from the link.');
  const c = body.credential || {};
  checkClientData(unb64url(c.clientDataJSON), {type: 'webauthn.create', challenge: ch.challenge, origin});
  const authData = parseAuthData(unb64url(c.authenticatorData), {attested: true});
  const rpId = rpIdOf(origin);
  if (!equalBytes(authData.rpIdHash, await sha256(enc.encode(rpId)))) throw new HttpError(400, 'This passkey was made for another site.');
  if (!authData.userPresent || !authData.userVerified) throw new HttpError(400, 'Your device did not confirm it was you (Face ID, fingerprint or PIN). Please try again.');
  const rawId = unb64url(c.id);
  if (!equalBytes(rawId, authData.credentialId)) throw new HttpError(400, 'Malformed passkey data.');
  const alg = Number(c.publicKeyAlgorithm);
  if (!ALGS[alg]) throw new HttpError(400, 'This device offered a key type that is not supported.');
  const spki = unb64url(c.publicKey);
  try {
    await crypto.subtle.importKey('spki', spki, ALGS[alg].import, false, ['verify']);
  } catch {
    throw new HttpError(400, 'The passkey could not be read.');
  }
  const label = typeof body.label === 'string' ? body.label.replace(/[\u0000-\u001f]/g, ' ').slice(0, 60) : null;
  const t = now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO credentials (id, user_id, public_key, algorithm, sign_count, rp_id, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(b64url(rawId), invite.id, b64(spki), alg, authData.signCount, rpId, label, t),
    env.DB.prepare('UPDATE invites SET used_at = ? WHERE token_hash = ?').bind(Date.now(), invite.token_hash),
  ]);
  await audit(env, invite.id, 'passkey.registered', `${rpId} ${label || ''}`);
  return createSession(request, env, invite);
}

/* ------------------------------------------------------------------ sign-in */

export async function loginOptions(request, env) {
  const origin = requestOrigin(env, request);
  const {id, challenge} = await newChallenge(env, 'login', null);
  return json({challengeId: id, publicKey: {challenge, rpId: rpIdOf(origin), timeout: 180000, userVerification: 'required', allowCredentials: []}});
}

export async function loginVerify(request, env) {
  const origin = requestOrigin(env, request);
  const ipKey = `ip:${clientIp(request)}`;
  await rateLimit(env, ipKey, 30);
  const body = await readJson(request, 16384);
  const ch = await takeChallenge(env, body.challengeId, 'login');
  const c = body.credential || {};
  const fail = async (msg, status = 401) => {
    await recordFailure(env, ipKey);
    throw new HttpError(status, msg);
  };
  const row = typeof c.id === 'string' && c.id.length < 1400
    ? await env.DB.prepare(`SELECT c.id, c.user_id, c.public_key, c.algorithm, c.sign_count, c.rp_id, u.email, u.name, u.role, u.disabled
        FROM credentials c JOIN users u ON u.id = c.user_id WHERE c.id = ?`).bind(c.id).first()
    : null;
  if (!row || row.disabled) await fail('This passkey is not registered for the website editor.');
  const rpId = rpIdOf(origin);
  if (row.rp_id !== rpId) await fail('This passkey belongs to another address of the editor.');
  const clientRaw = unb64url(c.clientDataJSON);
  checkClientData(clientRaw, {type: 'webauthn.get', challenge: ch.challenge, origin});
  const authRaw = unb64url(c.authenticatorData);
  const authData = parseAuthData(authRaw);
  if (!equalBytes(authData.rpIdHash, await sha256(enc.encode(rpId)))) await fail('This passkey was made for another site.');
  if (!authData.userPresent || !authData.userVerified) await fail('Your device did not confirm it was you. Please try again.');
  const signed = new Uint8Array(authRaw.length + 32);
  signed.set(authRaw, 0);
  signed.set(await sha256(clientRaw), authRaw.length);
  let ok = false;
  try { ok = await verifySignature(row.algorithm, unb64(row.public_key), signed, unb64url(c.signature)); } catch { ok = false; }
  if (!ok) await fail('The passkey could not be verified.');
  if (authData.signCount > 0 && row.sign_count > 0 && authData.signCount <= row.sign_count) {
    await audit(env, row.user_id, 'passkey.clone_suspected', row.id.slice(0, 16));
    await fail('This passkey looks copied and was refused. Contact your website administrator.', 403);
  }
  await env.DB.prepare('UPDATE credentials SET sign_count = ?, last_used_at = ? WHERE id = ?').bind(authData.signCount, now(), row.id).run();
  await clearFailures(env, ipKey);
  await audit(env, row.user_id, 'login.passkey', `ip=${clientIp(request)}`);
  return createSession(request, env, {id: row.user_id, email: row.email, name: row.name, role: row.role});
}

/* ----------------------------------------------------------- invite links */

export async function createInvite(env, userId, ttl = INVITE_TTL) {
  const token = randomToken(32);
  await env.DB.prepare('INSERT INTO invites (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256Hex(token), userId, Date.now() + ttl, now()).run();
  return token;
}

/* A signed-in user creates a link to add a passkey on another device. */
export async function inviteSelf(request, env) {
  const session = await requireSession(request, env);
  const token = await createInvite(env, session.user.id, 24 * 3600 * 1000);
  await audit(env, session.user.id, 'invite.self');
  return json({token, expiresInHours: 24});
}

export async function listPasskeys(request, env) {
  const session = await requireSession(request, env);
  const {results} = await env.DB.prepare('SELECT id, label, created_at, last_used_at FROM credentials WHERE user_id = ? ORDER BY created_at').bind(session.user.id).all();
  return json({passkeys: results.map(r => ({...r, id: r.id.slice(0, 12)}))});
}
