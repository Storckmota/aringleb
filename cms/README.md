# Aringleb CMS

A visual editor for aringleb.com. The client signs in with a passkey, opens a
page, and edits the real page: clicks a headline and types, clicks a photo and
replaces it, adds or reorders press cards and reels, then presses **Publish**.
No Git, no terminal, no manual deploy.

```
 Browser                         Netlify (aringleb.com)                Cloudflare (free plan)
 ───────                         ──────────────────────                ──────────────────────
 aringleb.com/admin/  ─────────▶ static editor (/admin/)
   (passkey sign-in,             /api/*   ── proxy (_redirects) ─────▶ Worker  aringleb-cms
    visual editing)              /media/* ── proxy, unless the file          D1  content, drafts,
                                             is already in the deploy            history, users
 upload parts (photos, video) ─────────── straight to the Worker ─────▶      R2  photos, videos
                                                                             │
 public visitors ──────────────▶ static site (HTML rendered from      ◀─────┘ Publish → build hook
                                  the published content at build)         build reads /api/public/release
```

The public site never calls the CMS: content is rendered into the HTML at
build time and uploaded media are copied into the deploy. If the Worker is
down, the site is unaffected; only editing pauses.

## How content reaches the website

1. Every edit is saved as a **draft** in D1 (autosave, about a second after typing stops).
2. **Publish** validates all drafts, freezes them into an immutable *release*,
   and calls the Netlify build hook once (a 60-second cooldown prevents double publishes).
3. Netlify runs `npm run build`: `cms/build/vite-plugin.mjs` fetches the latest
   release, validates it again, renders it **into the HTML** of each page (so
   Google and no-JS visitors get the full text) and copies uploaded media into
   the deploy; `cms/scripts/build-editor.mjs` adds the editor at `/admin/`.
4. Each build writes `<meta name="cms-release" content="N">`; the editor reads
   it back from aringleb.com and shows **Published** when the new release is live.

If the CMS is unreachable or the content fails validation, the build fails and
Netlify keeps serving the previous version. Without `CMS_API_URL` the build
uses `cms/content/*.json` (the migrated production content) and leaves the
editor out.

## What can be edited

| Page | Editable |
|---|---|
| All pages | Menu items, menu button, social profile links (4 places), skip link, footer name/line/columns/links/copyright/signature, SEO title, description, social sharing title/description/image |
| Home | Opening word, hero headline (2 lines), name, photo, button; career strip (list); About title, photo, biography paragraphs (list), button; quote and attribution; Cases title, intro, the house circles (list, each optionally opening a case); Burgermeister case (word, kicker, title, 3 photos, story paragraphs, figures, recognition list, website button); The Office case (kicker, title, 2 photos, paragraphs); Social section title and button (the 3 reels are the first 3 Insights reels) |
| Press | Title; featured coverage and more coverage (lists of cards: label, outlet, description, logo/photo **or** name plate, link **or** static label); blog heading and empty text; closing button |
| Insights | Title, intro, follow button; reels (list: title, subtitle, Instagram link, cover, MP4 video); link text; closing button |
| Opportunities | Title, intro (bold/italic), the three cards, closing argument (paragraph list), ways to work together (list), important note |
| Contact | Title, intro, e-mail, location, every form label/placeholder, reasons list, send button |
| Tracking & Integrations | Google Tag Manager, GA4, Google Ads, Meta Pixel (validated IDs + on/off), consent banner texts, privacy link |

Not editable on purpose: the A—R monogram (logo), icon artwork, layout and
colours, accessibility-only texts (screen-reader labels), and the `/cases/`
forwarding page. Lists have limits (e.g. at most 12 featured press cards) so
nothing can break the layout.

## Sign-in: passkeys

The production sign-in is a **passkey**: Face ID, Touch ID, a fingerprint,
Windows Hello or the device PIN. There is no password to guess, reuse or phish.

* **First sign-in:** an administrator runs
  `npm run user -- invite --email <client-email> --name "Fernanda" --remote`
  and sends the printed one-time link (valid 72 hours) privately. Opening it
  creates the passkey and signs her in.
* **Another device:** in the editor, *Add another device* creates a one-time
  link (24 hours). Passkeys saved in iCloud Keychain or Google Password
  Manager usually appear on the person's other devices by themselves.
* **Lost access:** the administrator sends a new invite link.

Why not Cloudflare Access: Zero Trust onboarding requires entering payment
details even on its free plan, and Access cannot protect an editor served
from aringleb.com that calls an API on another origin without extra
configuration. Why not passwords: PBKDF2 at 100 000 iterations costs far more
than the Workers Free 10 ms CPU limit per request; a passkey check costs
about 2–3 ms. Password sign-in still exists for development
(`PASSWORD_LOGIN=on`), unchanged in strength, and is off in production.

## Security

* Passkey checks: single-use challenge (5 min), page origin, RP ID hash,
  user-presence **and** user-verification flags, the signature, and a
  signature counter that may never go backwards (cloned keys are refused).
* Sessions: random 256-bit token in an `HttpOnly; Secure; SameSite=Strict`
  `__Host-` cookie on aringleb.com (through Netlify's proxy); only its SHA-256
  is stored. 12 h idle, 7 days maximum.
* Every API write needs the per-session CSRF token and an allowed origin
  (`ALLOWED_ORIGINS`). Failed sign-ins are rate-limited per IP.
* All content is validated on the server against `cms/shared/schema.mjs` on
  every save, again on publish, and again in the site build. Text is always
  inserted as text; links must be `https://`, `mailto:`, `tel:` or a page of the site.
* Uploads are declared first (sizes and SHA-256), then sent in parts with a
  30-minute HMAC token. The Worker reads the first 256 KB of each file to
  confirm what it really is (JPEG, PNG, WebP, AVIF, MP4 only — never SVG or
  HTML) and R2 verifies every checksum. Originals are private; only resized
  versions are served. A storage cap (`MEDIA_QUOTA_MB`, default 8 GB) keeps
  usage under R2's free 10 GB.
* A file still used by a draft, a saved version or any publication cannot be
  deleted (`media_refs` index, maintained on every write).
* Tracking accepts IDs only, never code. The public page loads tags only
  after the visitor accepts cookies, and never twice.
* The editor runs under a strict Content-Security-Policy (`_headers`).

## CPU budget (Workers Free: 10 ms per request)

Measured with `node scripts/cpu-bench.mjs` (average CPU over hundreds of runs
on a slow, busy laptop; Cloudflare's servers are faster):

| Request | CPU |
|---|---|
| Passkey sign-in | ~2.4 ms |
| Session check (every request) | ~0.2 ms |
| Autosave of a page | ~2.7 ms |
| Publish (all 7 documents) | ~4.5 ms |
| Upload: check a 21 MB original | ~0.5 ms |
| Upload: check one resized version | ~0.7 ms |
| "Is this file still used?" | ~0.4 ms |

Database and storage calls are I/O and do not count toward the limit.

## Costs

| Service | Free allowance | Card needed? | This site's use |
|---|---|---|---|
| Cloudflare Workers | 100 000 requests/day, 10 ms CPU each | No | a few hundred per editing session |
| Cloudflare D1 | 5 GB, 5 M rows read and 100 k written per day, 500 MB per database, 7-day Time Travel | No | < 5 MB |
| Cloudflare R2 | 10 GB stored, 1 M writes, 10 M reads per month, no egress fees | **The R2 "checkout" asks for a payment method** | photos ≈ 1–3 MB each with sizes |
| Netlify | depends on the account's plan | — | one production deploy per Publish; the editor's own traffic |

**R2 has no hard spending cap** in Cloudflare (spending limits cover Workers
only). The CMS enforces its own cap (`MEDIA_QUOTA_MB`, default 8 GB) and an
upload over it is refused with a clear message. Set a **Budget alert** in
Cloudflare Billing (e.g. at $1) as a second line of warning. With the cap in
place, 8 GB of storage and editing-only traffic stay within the free tier.

Netlify credit-based plans: each Publish is one production deploy
(15 credits); editor traffic through the proxy counts as normal requests and
bandwidth. On Netlify's legacy free plan, deploys use build minutes instead.
See the project's cost analysis for traffic estimates.

## First deployment

Needs: a Cloudflare account (free; R2 activation asks for a payment method),
access to the Netlify site, Node 20+. Nothing below touches the live site
until the last step.

**Cloudflare**

```bash
cd cms
npm install
npx wrangler login
npx wrangler d1 create aringleb-cms            # put the database_id in wrangler.toml
npx wrangler r2 bucket create aringleb-cms-media
npm run db:migrate:remote
npm run seed:remote                            # the migrated production content = publication #1
npx wrangler secret put UPLOAD_SECRET          # 32+ random characters
npx wrangler secret put DEPLOY_HOOK_URL        # after creating the Netlify build hook
# wrangler.toml [vars]: ALLOWED_ORIGINS = "https://aringleb.com"
npm run deploy
npm run user -- invite --email <client-email> --name "Fernanda" --remote
```

**Netlify** (site configuration)

1. *Link repository*: GitHub `Storckmota/aringleb`, production branch `main`,
   build command `npm run build`, publish directory `dist` (also in `netlify.toml`).
   The site was deployed manually until now; linking does not change the live
   site by itself.
2. Environment variable `CMS_API_URL` = the Worker URL
   (`https://aringleb-cms.<account>.workers.dev`).
3. *Build hooks* → add one for `main`; store its URL in the Worker
   (`DEPLOY_HOOK_URL`, above).
4. **Deploy preview first:** open a pull request from `cms/visual-cms`.
   Netlify builds `deploy-preview-N--<site>.netlify.app` at no credit cost.
   Compare it with aringleb.com (`npm run check:parity` locally does the same
   check). The editor itself cannot be signed into on preview addresses:
   passkeys are bound to aringleb.com. To try the editor on a preview, add
   its exact origin to `ALLOWED_ORIGINS` and create an invite with `--url`
   set to that origin.
5. Merge to `main` only after approval. Rollback: Netlify → Deploys → the
   previous deploy → *Publish deploy* (instant, no credits).

## Accounts

```bash
npm run user -- invite   --email <e-mail> --name "<name>" --remote   # first passkey or a lost device
npm run user -- disable  --email <e-mail> --remote                   # signs them out everywhere
npm run user -- enable   --email <e-mail> --remote
npm run user -- list --remote
```

## Rollback and backups

* **Content:** History → Publications → *Restore* copies any earlier
  publication into the drafts; review, then Publish. Every page also keeps
  its earlier saved versions.
* **Website:** Netlify keeps previous deploys (*Publish deploy*), independent of the CMS.
* **Database:** D1 Time Travel restores any minute of the last 7 days (Free plan):
  `npx wrangler d1 time-travel restore aringleb-cms --timestamp=<ISO time>`.
  For longer retention export regularly:
  `npx wrangler d1 export aringleb-cms --remote --output=backup-<date>.sql`.
* **Media:** files are never overwritten (named by content hash) and cannot be
  deleted while anything that can be restored uses them.

## Development and tests

```bash
cd cms && npm install
npm test                                   # from the site root: unit + security tests
node scripts/cpu-bench.mjs                 # CPU per request path
npm run test:e2e -- api --fresh            # Worker security + storage (no browser)
npm run test:e2e -- editor                 # passkey + visual editing (browser)
npm run test:e2e -- publish                # publish → rebuild → public site
npm run test:e2e -- history                # restore + phone layout
```

The e2e groups use the production topology locally: the site build with the
editor served on `localhost:4173` ("Netlify"), `/api` and `/media` proxied to
the Worker on `localhost:8787`, and a build-hook stand-in that runs the real
build. Passkeys use Chromium's virtual authenticator.

## Files

| Path | What |
|---|---|
| `shared/schema.mjs` | the content model: every editable field, its label, limits |
| `shared/render.mjs` | renders content into the page templates (build and editor) |
| `shared/validate.mjs` | server-side validation and normalisation |
| `shared/tracking.mjs` | tracking IDs → the config the consent script reads |
| `build/vite-plugin.mjs` | the site build integration |
| `content/*.json` | migrated production content (seed and fallback) |
| `migration/` | production snapshot + the script that extracted the content |
| `worker/src/` | API: `auth` (sessions), `webauthn` (passkeys), `content` (drafts, history, publish), `media` (uploads, index, serving), `config` |
| `worker/migrations/` | D1 schema |
| `admin/` | the editor |
| `scripts/` | editor build, seed, accounts, CPU benchmark, e2e runner |
| `e2e/` | end-to-end groups and the local Netlify stand-in |
