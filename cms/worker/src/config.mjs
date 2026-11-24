/* Deployment-dependent settings.

   ALLOWED_ORIGINS  comma-separated origins allowed to use the API from a
                    browser, e.g. "https://aringleb.com". The editor is served
                    by Netlify on that origin and Netlify proxies /api/* here,
                    so the browser sees one origin. The Worker's own origin is
                    always allowed (local development).
   PASSWORD_LOGIN   "on" enables e-mail + password sign-in (PBKDF2, 100 000
                    iterations). Off by default: on the Workers Free plan a
                    sign-in of that strength takes ~28 ms of CPU against a
                    10 ms limit. Passkeys are the production sign-in.
   UPLOAD_SECRET    HMAC key for short-lived upload tokens (secret).
   MEDIA_QUOTA_MB   hard cap for stored uploads (default 8000 = 8 GB, under
                    R2's 10 GB free tier).
   CMS_ENV          "development" on the dev Worker only. Publishing there is
                    saved in the CMS and no website is rebuilt; the editor
                    says so on every screen. Anything else is production,
                    where a missing deploy hook is reported as a failure. */

export function allowedOrigins(env, request) {
  const list = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  list.push(new URL(request.url).origin);
  return [...new Set(list)];
}

export function isAllowedOrigin(env, request, origin) {
  return Boolean(origin) && allowedOrigins(env, request).includes(origin);
}

/* The panel's origin as the browser sees it: the Origin header when it is
   one we allow, otherwise this Worker's own origin. */
export function panelOrigin(env, request) {
  const o = request.headers.get('Origin');
  return isAllowedOrigin(env, request, o) ? o : new URL(request.url).origin;
}

export const isDevelopment = env => env.CMS_ENV === 'development';

export const passwordLoginEnabled = env => env.PASSWORD_LOGIN === 'on';

export const mediaQuotaBytes = env => (Number(env.MEDIA_QUOTA_MB) > 0 ? Number(env.MEDIA_QUOTA_MB) : 8000) * 1024 * 1024;

export function uploadSecret(env) {
  if (env.UPLOAD_SECRET && env.UPLOAD_SECRET.length >= 32) return env.UPLOAD_SECRET;
  if (env.ALLOW_DEV_UPLOAD_SECRET === 'true') return 'local-development-only-upload-secret-0000';
  return null;
}
