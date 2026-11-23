/* A software passkey for tests: real P-256 keys and real signatures, built
   the way a phone or laptop builds them (authenticatorData, clientDataJSON,
   DER-encoded ECDSA). Lets the server-side checks be exercised without a
   browser. */

const enc = new TextEncoder();
const b64url = buf => Buffer.from(buf).toString('base64url');
const sha256 = async data => new Uint8Array(await crypto.subtle.digest('SHA-256', data));

function rawToDer(raw) {
  const int = b => {
    let v = [...b];
    while (v.length > 1 && v[0] === 0) v.shift();
    if (v[0] & 0x80) v = [0, ...v];
    return [0x02, v.length, ...v];
  };
  const body = [...int(raw.slice(0, 32)), ...int(raw.slice(32))];
  return new Uint8Array([0x30, body.length, ...body]);
}

export async function createSoftPasskey() {
  const keys = await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, true, ['sign', 'verify']);
  const credentialId = crypto.getRandomValues(new Uint8Array(32));
  let counter = 0;

  return {
    id: b64url(credentialId),
    async register({rpId, origin, challenge, flags = 0x45, rpIdOverride}) {
      const rpHash = await sha256(enc.encode(rpIdOverride || rpId));
      const authData = new Uint8Array([...rpHash, flags, 0, 0, 0, 0, ...new Uint8Array(16), 0, credentialId.length, ...credentialId]);
      const clientData = enc.encode(JSON.stringify({type: 'webauthn.create', challenge, origin, crossOrigin: false}));
      return {
        id: b64url(credentialId),
        clientDataJSON: b64url(clientData),
        authenticatorData: b64url(authData),
        publicKey: b64url(await crypto.subtle.exportKey('spki', keys.publicKey)),
        publicKeyAlgorithm: -7,
      };
    },
    async sign({rpId, origin, challenge, flags = 0x05, count, type = 'webauthn.get', tamper = false}) {
      counter = count ?? counter + 1;
      const rpHash = await sha256(enc.encode(rpId));
      const authData = new Uint8Array([...rpHash, flags, (counter >>> 24) & 255, (counter >>> 16) & 255, (counter >>> 8) & 255, counter & 255]);
      const clientData = enc.encode(JSON.stringify({type, challenge, origin, crossOrigin: false}));
      const signed = new Uint8Array([...authData, ...(await sha256(clientData))]);
      const raw = new Uint8Array(await crypto.subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, keys.privateKey, signed));
      if (tamper) raw[10] ^= 0xff;
      return {
        id: b64url(credentialId),
        clientDataJSON: b64url(clientData),
        authenticatorData: b64url(authData),
        signature: b64url(rawToDer(raw)),
        userHandle: null,
      };
    },
  };
}
