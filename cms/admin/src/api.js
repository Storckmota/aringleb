/* Thin client for the CMS API. Every write carries the CSRF token; a 401
   anywhere sends the editor back to the sign-in screen. */

let csrf = '';
let onSignedOut = () => {};

export function setCsrf(token) { csrf = token || ''; }
export function onSignOut(fn) { onSignedOut = fn; }

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || `Request failed (${status})`);
    this.status = status;
    this.body = body || {};
  }
}

export async function api(path, {method = 'GET', body, form, signal} = {}) {
  const headers = {};
  if (method !== 'GET') headers['X-CSRF-Token'] = csrf;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, {method, headers, body: payload, credentials: 'same-origin', signal});
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(0, {error: 'No connection to the CMS. Check your internet connection and try again.'});
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.signedOut && !path.endsWith('/auth/login')) onSignedOut();
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/* One upload part, straight to the CMS server, authorised by the upload
   token (not the session cookie), with progress. */
export function putBinary(url, blob, token, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', blob.type || 'application/octet-stream');
    xhr.upload.onprogress = e => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* keep {} */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data));
    };
    xhr.onerror = () => reject(new ApiError(0, {error: 'The upload was interrupted. Please try again.'}));
    xhr.send(blob);
  });
}
