/* Passkey sign-in in the browser (WebAuthn). The server does all checks;
   this file only converts between the API's base64url strings and the
   ArrayBuffers the browser expects. */

import {api} from './api.js';

const toBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const toB64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const passkeysSupported = () => Boolean(window.PublicKeyCredential && navigator.credentials?.create);

function explain(err) {
  if (err?.name === 'NotAllowedError') return 'Sign-in was cancelled or took too long. Please try again.';
  if (err?.name === 'InvalidStateError') return 'This device already has a passkey for the editor. Use “Sign in” instead.';
  if (err?.name === 'SecurityError') return 'Passkeys only work on the editor’s own address (https). Please open the link exactly as it was sent.';
  return err?.message || 'Something went wrong. Please try again.';
}

export async function signInWithPasskey() {
  if (!passkeysSupported()) throw new Error('This browser cannot use passkeys. Please use an up-to-date Safari, Chrome, Edge or Firefox.');
  const {challengeId, publicKey} = await api('/api/auth/passkey/login/options', {method: 'POST', body: {}});
  let cred;
  try {
    cred = await navigator.credentials.get({publicKey: {...publicKey, challenge: toBytes(publicKey.challenge), allowCredentials: []}});
  } catch (err) {
    throw new Error(explain(err));
  }
  const r = cred.response;
  return api('/api/auth/passkey/login', {method: 'POST', body: {challengeId, credential: {
    id: cred.id,
    clientDataJSON: toB64url(r.clientDataJSON),
    authenticatorData: toB64url(r.authenticatorData),
    signature: toB64url(r.signature),
    userHandle: r.userHandle ? toB64url(r.userHandle) : null,
  }}});
}

export async function registerPasskey(token, label) {
  if (!passkeysSupported()) throw new Error('This browser cannot create passkeys. Please use an up-to-date Safari, Chrome, Edge or Firefox.');
  const {challengeId, publicKey} = await api('/api/auth/passkey/register/options', {method: 'POST', body: {token}});
  let cred;
  try {
    cred = await navigator.credentials.create({publicKey: {
      ...publicKey,
      challenge: toBytes(publicKey.challenge),
      user: {...publicKey.user, id: toBytes(publicKey.user.id)},
      excludeCredentials: publicKey.excludeCredentials.map(c => ({...c, id: toBytes(c.id)})),
    }});
  } catch (err) {
    throw new Error(explain(err));
  }
  const r = cred.response;
  const spki = r.getPublicKey?.();
  if (!spki) throw new Error('This browser is too old to create a passkey for the editor. Please update it and open the link again.');
  return api('/api/auth/passkey/register', {method: 'POST', body: {token, challengeId, label, credential: {
    id: cred.id,
    clientDataJSON: toB64url(r.clientDataJSON),
    authenticatorData: toB64url(r.getAuthenticatorData()),
    publicKey: toB64url(spki),
    publicKeyAlgorithm: r.getPublicKeyAlgorithm(),
  }}});
}

export function deviceLabel() {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${os} · ${browser}`;
}
