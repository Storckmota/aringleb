/* Aringleb CMS — Cloudflare Worker entry.

   /api/*      JSON API (everything but sign-in and the public release
               requires a session; writes also require the CSRF token;
               upload parts and AI draft runs use a short-lived token)
   /media/*    uploaded images and videos (public, immutable)
   /admin/*    the editor (static files, see public/_headers for the CSP)
   /site/*     the page templates the editor renders drafts into (static)
   /           → /admin/ */

import {HttpError, json, errorResponse, withSecurity} from './http.mjs';
import {login, logout, me, changePassword} from './auth.mjs';
import {listDocs, saveDoc, listRevisions, getRevision, restoreRevision, listReleases, restoreRelease, publish, publishStatus, publicRelease} from './content.mjs';
import {listMedia, beginUpload, putPart, commitUpload, uploadCors, updateMedia, deleteMedia, serveMedia} from './media.mjs';
import {aiStatus, createGeneration, latestGeneration, runGeneration} from './news.mjs';
import {registerOptions, registerVerify, loginOptions, loginVerify, inviteSelf, listPasskeys} from './webauthn.mjs';

const RUN_PATH = /^\/api\/news\/generations\/([a-f0-9]{32})\/run$/;

const routes = [
  ['POST', /^\/api\/auth\/login$/, (r, e) => login(r, e)],
  ['POST', /^\/api\/auth\/logout$/, (r, e) => logout(r, e)],
  ['GET', /^\/api\/auth\/me$/, (r, e) => me(r, e)],
  ['POST', /^\/api\/auth\/password$/, (r, e) => changePassword(r, e)],
  ['POST', /^\/api\/auth\/passkey\/register\/options$/, (r, e) => registerOptions(r, e)],
  ['POST', /^\/api\/auth\/passkey\/register$/, (r, e) => registerVerify(r, e)],
  ['POST', /^\/api\/auth\/passkey\/login\/options$/, (r, e) => loginOptions(r, e)],
  ['POST', /^\/api\/auth\/passkey\/login$/, (r, e) => loginVerify(r, e)],
  ['POST', /^\/api\/auth\/invite$/, (r, e) => inviteSelf(r, e)],
  ['GET', /^\/api\/auth\/passkeys$/, (r, e) => listPasskeys(r, e)],
  ['GET', /^\/api\/docs$/, (r, e) => listDocs(r, e)],
  ['PUT', /^\/api\/docs\/([a-z]+)$/, (r, e, m) => saveDoc(r, e, m[1])],
  ['GET', /^\/api\/docs\/([a-z]+)\/revisions$/, (r, e, m) => listRevisions(r, e, m[1])],
  ['GET', /^\/api\/docs\/([a-z]+)\/revisions\/(\d+)$/, (r, e, m) => getRevision(r, e, m[1], Number(m[2]))],
  ['POST', /^\/api\/docs\/([a-z]+)\/revisions\/(\d+)\/restore$/, (r, e, m) => restoreRevision(r, e, m[1], Number(m[2]))],
  ['GET', /^\/api\/releases$/, (r, e) => listReleases(r, e)],
  ['POST', /^\/api\/releases\/(\d+)\/restore$/, (r, e, m) => restoreRelease(r, e, Number(m[1]))],
  ['POST', /^\/api\/publish$/, (r, e) => publish(r, e)],
  ['GET', /^\/api\/publish\/status$/, (r, e) => publishStatus(r, e)],
  ['GET', /^\/api\/public\/release$/, (r, e) => publicRelease(r, e)],
  ['GET', /^\/api\/media$/, (r, e) => listMedia(r, e)],
  ['POST', /^\/api\/media\/uploads$/, (r, e) => beginUpload(r, e)],
  ['PUT', /^\/api\/media\/uploads\/([a-f0-9]{32})\/(original|w\d{2,4})$/, (r, e, m) => putPart(r, e, m[1], m[2])],
  ['POST', /^\/api\/media\/uploads\/([a-f0-9]{32})\/commit$/, (r, e, m) => commitUpload(r, e, m[1])],
  ['PATCH', /^\/api\/media\/([a-f0-9]{32})$/, (r, e, m) => updateMedia(r, e, m[1])],
  ['DELETE', /^\/api\/media\/([a-f0-9]{32})$/, (r, e, m) => deleteMedia(r, e, m[1])],
  ['GET', /^\/api\/news\/ai$/, (r, e) => aiStatus(r, e)],
  ['GET', /^\/api\/news\/generations$/, (r, e) => latestGeneration(r, e)],
  ['POST', /^\/api\/news\/generations$/, (r, e) => createGeneration(r, e)],
  ['POST', RUN_PATH, (r, e, m, ctx) => runGeneration(r, e, m[1], ctx)],
];

async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path.startsWith('/media/')) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', {status: 405});
    return serveMedia(request, env, path.slice('/media/'.length));
  }

  if (path.startsWith('/api/')) {
    // Upload parts and AI draft runs come straight from the editor's origin
    // (CORS), past Netlify's 26-second proxy.
    const isRun = RUN_PATH.test(path);
    if (isRun || (path.startsWith('/api/media/uploads/') && !path.endsWith('/commit'))) {
      const cors = uploadCors(env, request, isRun ? 'POST, OPTIONS' : 'PUT, OPTIONS');
      if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers: cors});
      try {
        const res = await routeApi(request, env, path, ctx);
        const out = new Response(res.body, res);
        for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
        return out;
      } catch (err) {
        const res = errorResponse(err);
        for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
        return res;
      }
    }
    return routeApi(request, env, path, ctx);
  }

  if (path === '/' || path === '/admin') return Response.redirect(`${url.origin}/admin/`, 302);
  // Unknown paths under the editor fall back to the app shell.
  if (path.startsWith('/admin/') && env.ASSETS) return env.ASSETS.fetch(new Request(new URL('/admin/index.html', url), request));
  return new Response('Not found', {status: 404, headers: {'Content-Type': 'text/plain'}});
}

async function routeApi(request, env, path, ctx) {
  for (const [method, re, fn] of routes) {
    const m = re.exec(path);
    if (!m) continue;
    if (request.method !== method && !(method === 'GET' && request.method === 'HEAD')) continue;
    return fn(request, env, m, ctx);
  }
  const known = routes.some(([, re]) => re.test(path));
  throw new HttpError(known ? 405 : 404, known ? 'Method not allowed.' : 'Not found.');
}

export default {
  async fetch(request, env, ctx) {
    try {
      return withSecurity(await handle(request, env, ctx));
    } catch (err) {
      return withSecurity(errorResponse(err));
    }
  },
};

export {json};
