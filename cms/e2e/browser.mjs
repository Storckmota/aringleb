/* Shared Playwright setup for the browser groups. Uses the Chromium build
   already installed for playwright-core (no download at test time). */
import {chromium} from 'playwright-core';
import {existsSync, readdirSync, mkdirSync} from 'node:fs';
import {readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {homedir} from 'node:os';
import {PANEL} from './netlify-local.mjs';

export const ARTIFACTS = resolve(import.meta.dirname, '.artifacts');
mkdirSync(ARTIFACTS, {recursive: true});
const CRED_FILE = resolve(ARTIFACTS, 'passkey-test-editor.json');

function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), process.platform === 'win32' ? 'AppData/Local/ms-playwright' : '.cache/ms-playwright');
  const dirs = existsSync(base) ? readdirSync(base).filter(d => /^chromium-\d+$/.test(d)).sort().reverse() : [];
  for (const d of dirs) {
    for (const exe of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
      const p = join(base, d, exe);
      if (existsSync(p)) return p;
    }
  }
  return undefined;
}

export async function launch() {
  // Small footprint: this machine often has little free memory.
  return chromium.launch({executablePath: findChromium(), headless: true, args: ['--renderer-process-limit=2', '--disable-dev-shm-usage', '--js-flags=--max-old-space-size=256']});
}

/* A page that records console errors, CSP violations and failed requests. */
export async function trackedPage(context) {
  const page = await context.newPage();
  page.problems = [];
  const keep = (kind, text) => page.problems.push(`${kind}: ${text}`);
  page.on('console', m => { if (m.type() === 'error') keep('console', m.text()); });
  page.on('pageerror', e => keep('pageerror', e.message));
  // ERR_ABORTED is a cancellation (the editor re-rendered the page while an
  // image was still loading), not a failure; every other error is kept.
  page.on('requestfailed', r => {
    if (/\/api\/publish\/status|favicon|googletagmanager|facebook|\.mp4/.test(r.url()) || r.failure()?.errorText === 'net::ERR_ABORTED') return;
    keep('requestfailed', `${r.url()} ${r.failure()?.errorText}`);
  });
  return page;
}

/* A platform authenticator with user verification, like Face ID or
   Windows Hello, through the DevTools WebAuthn domain. Credentials are kept
   in a file so later test groups sign in with the same passkey. */
export async function virtualAuthenticator(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const {authenticatorId} = await cdp.send('WebAuthn.addVirtualAuthenticator', {options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  }});
  if (existsSync(CRED_FILE)) {
    for (const credential of JSON.parse(await readFile(CRED_FILE, 'utf8'))) await cdp.send('WebAuthn.addCredential', {authenticatorId, credential});
  }
  return {
    async save() {
      const {credentials} = await cdp.send('WebAuthn.getCredentials', {authenticatorId});
      await writeFile(CRED_FILE, JSON.stringify(credentials));
      return credentials.length;
    },
    count: async () => (await cdp.send('WebAuthn.getCredentials', {authenticatorId})).credentials.length,
  };
}

/* Every sign-in advances the passkey's signature counter, and the server
   refuses a counter that goes backwards (a cloned key). Like a real device,
   the stored copy is updated after each use. */
export async function signIn(page) {
  const auth = await virtualAuthenticator(page);
  await page.goto(`${PANEL}/admin/`);
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.locator('.sidenav').waitFor({timeout: 30000});
  await auth.save();
  return auth;
}

export const canvasFrame = page => page.frameLocator('iframe.canvas');
export const shot = (page, name) => page.screenshot({path: join(ARTIFACTS, `${name}.png`)});
