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
| News (Articles) | Articles: title, summary, text, web address, date, cover photo, status (draft / on the website), and the Instagram source (link, caption, video) the AI drafts from |

Not editable on purpose: the A—R monogram (logo), icon artwork, layout and
colours, accessibility-only texts (screen-reader labels), and the `/cases/`
forwarding page. Lists have limits (e.g. at most 12 featured press cards) so
nothing can break the layout.

## News: articles and AI drafts

The editor opens on **Create an Article**. Fernanda pastes the link of an
Instagram post, attaches its video (MP4) and pastes its caption, then presses
**Generate Draft**: the AI suggests a title, a summary and the article text,
in English, from that material. She edits it, and the article reaches the
website only when she sets it to *On the website* and presses **Publish**,
like any other change. The AI never publishes anything.

**Where articles appear.** Each article on the website has its own page at
`/press/<address>/` (the Press page's header, footer, fonts and scripts, with
the article as its content) and an entry in the list in the Press page's Blog
section (`#blog`), newest first; they are added to `sitemap.xml`. Drafts are
never published: the release, which the build reads, holds only the articles
marked *On the website*, without the Instagram caption and video
(`shared/news.mjs`, `publicNews`). The Blog section's heading and "no
articles" line stay editable on the Press page (e.g. rename "Blog" to "News").

**Content model.** All articles are one document, `news`
(`shared/schema.mjs`), so autosave, History, restore and Publish work as for
the pages. An article is checked strictly (title, summary, text, address,
date, cover with its description) only once it is marked *On the website*; a
half-written draft never blocks publishing the rest of the site.

Editing a draft article is saved but is **not a change to publish**: the
editor offers Publish only when what the website shows changes (an article
set to *On the website*, edited, or taken off). Each publication keeps a
hash of the articles it put on the website (`releases.news_public`); the
Worker compares the saved draft with it when the editor loads, on every save
of News, and before publishing, which refuses a publication that would
rebuild the website with nothing new. So a draft never costs a Netlify
build, and the AI, which only fills a draft, cannot cause one.

At most 40 articles are kept at once (`MAX_ARTICLES`), because every autosave
and publish handles the whole document (CPU measurements in *CPU budget*).
Beyond that, the next step is one document per article.

**The AI: Google's `gemini-3.8-flash`, through OpenRouter or the Gemini
API.** A Gemini model takes the video itself in one request: its audio track
(speech), one frame per second (what is shown, and the text on screen, read
from the frames) and the caption. Two routes reach it, with the same prompt,
answer schema, checks and editor; the Worker picks one by the key it has:

* **OpenRouter** (`OPENROUTER_API_KEY` set; `worker/src/openrouter.mjs`),
  model `google/gemini-3.8-flash`. One Chat Completions request: the video
  as a `video_url` part, the caption as text, the answer schema as
  `response_format`. On OpenRouter only Google Gemini models take video, and
  a video that is not a YouTube link only as base64 inside the JSON (Google
  AI Studio does not take video addresses, Google Vertex none). The Worker
  streams the video from R2 and encodes it as it goes (never held whole in
  memory, sent with its exact length), but encoding costs CPU: ~10 ms for
  8 MB, ~40 ms for 30 MB, ~190 ms for 80 MB measured in workerd, over the
  10 ms of Workers Free. **This route needs Workers Paid** ($5 a month;
  30 s of CPU per request by default). Google AI Studio takes up to 100 MB
  inline per request, Vertex 256 MB per part: a request over ~95 MB (a video
  over ~70 MB) is sent to Vertex only. OpenRouter does not report the video's
  length, so the 3-minute limit is checked by the editor when the video is
  attached, not again by the server.
* **Gemini API** (`GEMINI_API_KEY`, when there is no OpenRouter key;
  `worker/src/gemini.mjs`): the video goes to Google's Files API as raw bytes
  (no base64), so it fits Workers Free; Google measures the video, and the
  server refuses one over 3 minutes.

The OpenAI API takes no video: its models take text and images, the
Responses API's inputs are text, image and file, and OpenAI's own example
extracts frames to send them as images. A draft from OpenAI would need the
audio and the frames extracted first (not built).

The video is read at Google's default media resolution (about 70 tokens per
frame); text shown for less than a second, fast cuts and small type can be
missed. The editor says so, and lists the points the AI suggests checking.
Google recommends its high resolution (about 280 tokens per frame, three
times the video cost) for text-heavy video: worth trying once real Reels have
been tested, if on-screen text is being missed.

The request is the REST `generateContent` call as Google documents it
(checked 2026-12-09): the video as a Files API `fileData` part,
`responseMimeType` + `responseJsonSchema`, the file's
`videoMetadata.videoDuration`, `usageMetadata` for the token counts. Google's
newer pages show the Interactions API first; `generateContent` remains
documented, with no deprecation date.

* Model: https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash
* Prices: https://ai.google.dev/gemini-api/docs/pricing
* Video and tokens: https://ai.google.dev/gemini-api/docs/video-understanding,
  https://ai.google.dev/gemini-api/docs/media-resolution
* Files API: https://ai.google.dev/gemini-api/docs/files
* REST reference: https://ai.google.dev/api/generate-content, https://ai.google.dev/api/files
* Data use: https://ai.google.dev/gemini-api/terms
* Inline (base64) limits: https://ai.google.dev/gemini-api/docs/file-input-methods,
  https://docs.cloud.google.com/vertex-ai/generative-ai/docs/multimodal/video-understanding

OpenRouter (checked 2026-12-09): the video as a `video_url` part with a
`data:video/mp4;base64,…` address, `response_format` with `json_schema`,
`max_completion_tokens`, `usage` with the tokens and the cost charged, errors
as `{"error": {"code", "message"}}` with the HTTP status (401 key, 402 no
credit, 403 refused, 408 timeout, 413 too large, 429 busy, 502/503 provider).

* Video: https://openrouter.ai/docs/guides/overview/multimodal/videos,
  https://openrouter.ai/docs/guides/overview/multimodal/overview
* Model: https://openrouter.ai/google/gemini-3.8-flash
* Request and answer: https://openrouter.ai/docs/api/api-reference/chat/send-chat-completion-request,
  https://openrouter.ai/docs/guides/features/structured-outputs
* Providers: https://openrouter.ai/docs/guides/routing/provider-selection
* Data: https://openrouter.ai/docs/guides/privacy/data-collection,
  https://openrouter.ai/docs/guides/privacy/provider-logging
* Fees: https://openrouter.ai/docs/faq, https://openrouter.ai/pricing

OpenAI (checked 2026-12-09): https://developers.openai.com/api/docs/models,
https://developers.openai.com/api/reference/resources/responses/methods/create,
https://developers.openai.com/cookbook/examples/gpt_with_vision_for_video_understanding

How one draft is made (`worker/src/news.mjs`, `worker/src/gemini.mjs`,
`worker/src/openrouter.mjs`):

1. The video is uploaded like any other (straight to R2, SHA-256 checked) and
   kept in the media library. Link, caption and video are saved in the draft.
2. *Generate Draft* (session + CSRF, through the Netlify proxy) reads the
   saved draft, checks it (an Instagram post link; the video and/or caption;
   caption ≤ 2,200 characters; MP4 ≤ 80 MB; at most `AI_DAILY_LIMIT` drafts
   a day, 25 by default) and records a job with a 10-minute token.
3. The editor sends the job straight to the Worker (not through Netlify's
   26-second proxy). Through the Gemini API, the Worker streams the video
   from R2 to Google's Files API (raw bytes, no base64, no buffering), waits
   until Google has processed it, refuses it if Google measures more than 3
   minutes, asks for the draft and deletes Google's copy. Through OpenRouter,
   it sends one request with the video encoded as it streams from R2. Either
   way the instructions forbid adding facts, names, dates or quotes. The
   answer is stored before it is returned, and the connection is kept alive
   while the AI works (typically 20–60 seconds).
4. The editor puts the suggestion into the article. If the tab was closed,
   the stored result is offered when the article is reopened; a failure
   leaves the link, caption and video in place with *Try again*.

**What is kept, and for how long.** The video stays in R2 while any draft,
saved version or publication uses it (then it can be deleted in Media).
Through the Gemini API, Google's copy is deleted after each run (Google
would delete it after 48 hours); through OpenRouter the video travels inside
the request and no copy is uploaded to be deleted. Link and caption stay in the draft and its History. Jobs (material
sent, suggestion, token counts) are deleted after 30 days.

**Cost** (Gemini API paid tier, prices checked 2026-12-09: gemini-3.8-flash
$0.75 per million input tokens and $3.75 per million output tokens, thinking
included, until 31 Dec 2026, then $1.50 and $7.50; gemini-3.5-flash-lite $0.30
and $2.50. Tokens: ~100 per second of video at the default resolution, frames
and sound together; ~2,500 for instructions and caption; ~4,000 out,
including the model's thinking):

| Video | gemini-3.8-flash until 31 Dec 2026 | from 1 Jan 2027 | gemini-3.5-flash-lite |
|---|---|---|---|
| 30 s | ≈ $0.019 | ≈ $0.038 | ≈ $0.012 |
| 60 s | ≈ $0.021 | ≈ $0.043 | ≈ $0.013 |
| 90 s | ≈ $0.024 | ≈ $0.047 | ≈ $0.013 |

The answer costs more than the video. At high media resolution (~300 tokens
per second) the 3.8 Flash figures become $0.024 / $0.030 / $0.037 until 2027
and $0.047 / $0.061 / $0.074 after. The most one draft can cost (3-minute video,
answer at its 8,192-token cap) is ≈ $0.05, or ≈ $0.09 from 2027;
`AI_DAILY_LIMIT` (25) bounds a day. The editor stores Google's own token
counts with each job and the cost they come to.

Through OpenRouter: the same per-token prices ("billed at the provider's list
price", no markup per request), plus OpenRouter's fee when buying credits
(5.5% by card, $0.80 minimum, on the Standard plan), plus Workers Paid
($5 a month) for the CPU. The job stores the cost OpenRouter reports for
each request (`usage.cost`), or Google's list price if it reports none.

**Account and data.** The key comes from Google AI Studio. Without billing,
the free tier needs no card, but Google uses what is sent and the answers to
improve its products, people may review them, and Google asks not to send
personal or confidential information. With a Google Cloud project that has an
active billing account (a payment method), use counts as Paid Services: Google
does not use prompts, files or answers to improve its products, and keeps logs
for a limited period only to detect abuse (terms effective 23 March 2026).
Use the paid tier for the client's material, and set a budget alert in Google
Cloud Billing.

Through OpenRouter, the key comes from an OpenRouter account with credits.
OpenRouter does not store prompts or answers unless the account opts in
(it keeps metadata: token counts, latency). It routes to Google AI Studio
or Google Vertex; its documentation does not state, for either, how long
Google keeps the material or whether it trains on it. In the account's
privacy settings, turn off training on data (OpenRouter then does not route
to providers that train) and consider Zero Data Retention, then check that a
Gemini provider is still available for the model.

**Settings** (Worker; the keys never reach the browser):

```bash
# Either route; with both keys set, OpenRouter is used.
npx wrangler secret put OPENROUTER_API_KEY    # from openrouter.ai (needs Workers Paid, see above)
npx wrangler secret put GEMINI_API_KEY        # from Google AI Studio (fits Workers Free)
# optional [vars]: OPENROUTER_MODEL = "google/gemini-3.8-flash", GEMINI_MODEL = "gemini-3.5-flash-lite", AI_DAILY_LIMIT = "25"
```

Without either key the editor says AI drafts are not set up. The tests never
call Google or OpenRouter: `e2e/fake-gemini.mjs` stands in for both, reached
only with `ALLOW_TEST_AI_BASE=true` and a local `GEMINI_API_BASE` or
`OPENROUTER_API_BASE`; any other address is ignored and the Worker talks to
the real service. `npm run test:e2e -- news --ai=openrouter` runs the News
group through the OpenRouter route.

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
on a slow, busy laptop; Cloudflare's servers are faster, and runs on this
laptop vary by up to a third):

| Request | CPU |
|---|---|
| Passkey sign-in | ~2.4 ms |
| Session check (every request) | ~0.2 ms |
| Autosave of a page | ~2.7 ms |
| Publish (every document) | ~4.5 ms |
| Generate Draft, Gemini API route (streaming the video, waiting for Google) | < 1 ms (the waiting is I/O) |
| Generate Draft, OpenRouter route (encoding the video to base64; measured in workerd, this laptop) | 8 MB ~6–14 ms, 30 MB ~39–47 ms, 80 MB ~190 ms: **needs Workers Paid** |
| Upload: check a 21 MB original | ~0.5 ms |
| Upload: check one resized version | ~0.7 ms |
| "Is this file still used?" | ~0.4 ms |

News, with every article on the website. "At its limit": every field filled
to its maximum (title 140, summary 300, text 10,000, caption 2,200, cover
description 300 characters). "Typical": ~400 words, an 800-character caption.
Lowest to highest of four runs, 2026-12-09:

| News | Autosave | Publish, only News changed | Publish, every page changed |
|---|---|---|---|
| 25 articles at their limit (332 KB) | 5.5–7.3 ms | 8.3–12.7 ms | 7.5–10.9 ms |
| 40 articles at their limit (531 KB) | 7.8–10.6 ms | 10.8–13.9 ms | 12.5–16.7 ms |
| 40 typical articles (164 KB) | 3.3–6.6 ms | 4.5–6.7 ms | 5.5–7.7 ms |

Database and storage calls are I/O and do not count toward the limit.

## Costs

| Service | Free allowance | Card needed? | This site's use |
|---|---|---|---|
| Cloudflare Workers | 100 000 requests/day, 10 ms CPU each | No | a few hundred per editing session; AI drafts through OpenRouter need Workers Paid ($5/month) |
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
npx wrangler secret put GEMINI_API_KEY         # AI drafts (News); optional, see "News" above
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
npm run test:e2e -- news                   # Create an Article → AI draft (local stand-in) → publish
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
| `shared/news.mjs` | News: what is published, article pages, the Press list, addresses |
| `build/vite-plugin.mjs` | the site build integration |
| `content/*.json` | migrated production content (seed and fallback) |
| `migration/` | production snapshot + the script that extracted the content |
| `worker/src/` | API: `auth` (sessions), `webauthn` (passkeys), `content` (drafts, history, publish), `media` (uploads, index, serving), `news` + `gemini` (AI drafts), `config` |
| `worker/migrations/` | D1 schema |
| `admin/` | the editor |
| `scripts/` | editor build, seed, accounts, CPU benchmark, e2e runner |
| `e2e/` | end-to-end groups, the local Netlify stand-in and the Gemini stand-in |
