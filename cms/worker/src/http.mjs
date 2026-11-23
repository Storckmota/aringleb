/* Small HTTP helpers shared by the API modules. */

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

export function withSecurity(response) {
  const r = new Response(response.body, response);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!r.headers.has(k)) r.headers.set(k, v);
  return r;
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers},
  });
}

export function errorResponse(err) {
  if (err instanceof HttpError) return json({error: err.message, ...err.extra}, err.status);
  console.error('Unhandled error', err?.stack || err);
  return json({error: 'Something went wrong on the server. Please try again.'}, 500);
}

/* JSON bodies are capped well above any real document (largest ≈ 40 KB). */
export async function readJson(request, max = 512 * 1024) {
  const type = request.headers.get('Content-Type') || '';
  if (!type.startsWith('application/json')) throw new HttpError(415, 'Expected JSON.');
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > max) throw new HttpError(413, 'Request is too large.');
  const text = await request.text();
  if (text.length > max) throw new HttpError(413, 'Request is too large.');
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Invalid JSON.');
  }
}

export const now = () => new Date().toISOString();

export async function audit(env, userId, action, detail) {
  await env.DB.prepare('INSERT INTO audit (at, user_id, action, detail) VALUES (?, ?, ?, ?)')
    .bind(now(), userId ?? null, action, detail == null ? null : String(detail).slice(0, 500)).run();
}
