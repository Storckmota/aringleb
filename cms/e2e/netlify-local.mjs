/* A local stand-in for Netlify, so the browser tests use the production
   topology: the site build (with the editor at /admin/) served on
   http://localhost:4173, /api/* and /media/* proxied to the CMS Worker
   exactly like the generated _redirects rules (a static file at the same
   path wins), and a build hook that runs the real `npm run build`. */

import http from 'node:http';
import {spawn} from 'node:child_process';
import {readFile, stat} from 'node:fs/promises';
import {resolve, extname, join} from 'node:path';

export const SITE = resolve(import.meta.dirname, '../..');
const DIST = resolve(SITE, 'dist');
export const PANEL = 'http://localhost:4173';
// Same address as CMS_API_URL, as Netlify's proxy uses the configured URL:
// the Worker then reports it as the upload address the editor CSP allows.
const WORKER = 'http://localhost:8787';

export const hooks = [];
let building = Promise.resolve();
export const lastBuild = () => building;

export function runSiteBuild() {
  return new Promise((res, rej) => {
    const p = spawn('npm', ['run', 'build'], {cwd: SITE, shell: process.platform === 'win32', env: {...process.env, CMS_API_URL: 'http://localhost:8787'}});
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { out += d; });
    p.on('close', code => (code === 0 ? res(out) : rej(new Error(`site build failed:\n${out.slice(-3000)}`))));
  });
}

const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.avif': 'image/avif', '.jpg': 'image/jpeg', '.png': 'image/png', '.mp4': 'video/mp4', '.woff2': 'font/woff2', '.xml': 'application/xml', '.svg': 'image/svg+xml'};

/* _headers support for /admin/* (the editor CSP), as Netlify applies it. */
async function adminHeaders() {
  const text = await readFile(join(DIST, '_headers'), 'utf8').catch(() => '');
  const out = {};
  let active = false;
  for (const line of text.split('\n')) {
    if (!line.startsWith(' ') && line.trim()) active = line.trim() === '/admin/*';
    else if (active && line.includes(':')) {
      const i = line.indexOf(':');
      out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  }
  return out;
}

async function proxy(req, res) {
  const headers = {...req.headers};
  delete headers.host;
  delete headers.connection;
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : req;
  const r = await fetch(`${WORKER}${req.url}`, {method: req.method, headers, body, duplex: 'half', redirect: 'manual'});
  const out = {};
  r.headers.forEach((v, k) => { if (!['content-encoding', 'transfer-encoding', 'connection'].includes(k)) out[k] = v; });
  const cookies = r.headers.getSetCookie?.() || [];
  if (cookies.length) out['set-cookie'] = cookies;
  res.writeHead(r.status, out);
  if (r.body) for await (const chunk of r.body) res.write(chunk);
  res.end();
}

let headersCache = null;
const siteServer = http.createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, PANEL).pathname);
    if (path.includes('..')) throw new Error('bad path');
    let file = join(DIST, path);
    if ((await stat(file).catch(() => null))?.isDirectory()) file = join(file, 'index.html');
    const exists = await stat(file).then(s => s.isFile(), () => false);
    if (!exists && (path.startsWith('/api/') || path.startsWith('/media/'))) return await proxy(req, res);
    if (!exists) { res.writeHead(404, {'Content-Type': 'text/plain'}).end('Not found'); return; }
    const extra = path.startsWith('/admin/') ? (headersCache ??= await adminHeaders()) : {};
    res.writeHead(200, {'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', ...extra}).end(await readFile(file));
  } catch (err) {
    if (!res.headersSent) res.writeHead(502, {'Content-Type': 'text/plain'}).end(String(err.message));
  }
});

const hookServer = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url.startsWith('/build_hooks/e2etest')) {
    hooks.push({at: Date.now(), url: req.url});
    building = runSiteBuild().then(out => { headersCache = null; return out; });
    building.catch(err => console.error(err.message));
    res.writeHead(200).end('{}');
  } else res.writeHead(404).end();
});

function listen(srv, port, host) {
  return new Promise((res, rej) => {
    srv.once('error', err => rej(new Error(`Port ${port} is busy (${err.code}); stop the process using it and run again.`)));
    srv.listen(port, host, res);
  });
}

export async function startNetlify({build = true} = {}) {
  if (build) await runSiteBuild();
  await listen(siteServer, 4173, 'localhost');
  await listen(hookServer, 4180, '127.0.0.1');
}

export function stopNetlify() {
  siteServer.close();
  hookServer.close();
}
