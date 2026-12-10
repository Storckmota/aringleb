/* News: "Generate Draft", an AI-suggested title, summary and text for an
   article, from the Instagram material the client attached to it.

   The generation only ever writes its own row in `generations`. It does not
   import the publishing code, never writes a document or a release and never
   calls the website rebuild: the editor puts the suggestion into the draft,
   where the client reviews and edits it and publishes it herself.

     GET  /api/news/ai                     session: is it set up, limits, use today
     POST /api/news/generations            session + CSRF: {article}. Reads the
          article's SAVED draft (link, caption, video), checks it, records a
          job and returns a 10-minute token and the Worker's address.
     POST {base}/api/news/generations/<id>/run   that token (may be cross-origin)
          Sent straight to the Worker, like media uploads, because Netlify's
          proxy gives up after 26 s and a video takes longer. The result is
          stored before it is returned, so a closed tab loses nothing.
     GET  /api/news/generations?article=<key>    session: the latest job, to
          pick a result up again after a reload.

   The AI: through OpenRouter when OPENROUTER_API_KEY is set (one request,
   the video inside it as base64: openrouter.mjs), otherwise straight to the
   Gemini API (the video uploaded to Google's Files API: gemini.mjs).

   Kept: the job (material sent, result, token use) for 30 days. The video
   stays in the media library; Google's copy is deleted after each run. */

import {HttpError, json, readJson, now, audit} from './http.mjs';
import {requireSession} from './auth.mjs';
import {LIMITS, makeScopedToken, checkScopedToken} from './media.mjs';
import {geminiConfig, uploadFile, waitActive, videoSeconds, deleteFile, generateDraft, GenerationError} from './gemini.mjs';
import {openrouterConfig, generateDraftOpenRouter} from './openrouter.mjs';
import {isInstagramPost} from '../../shared/news.mjs';

export const NEWS_LIMITS = {
  videoBytes: LIMITS.videoBytes,
  videoSeconds: 180,
  captionChars: 2200,
};
const TOKEN_TTL = 10 * 60 * 1000;
const STALE_MS = 8 * 60 * 1000;
const KEEP_DAYS = 30;
const KEY = /^[a-z0-9-]{1,40}$/;

export const aiConfig = env => {
  const openrouter = openrouterConfig(env);
  return openrouter.configured ? openrouter : geminiConfig(env);
};

const dailyLimit = env => (Number(env.AI_DAILY_LIMIT) > 0 ? Math.min(Number(env.AI_DAILY_LIMIT), 500) : 25);
const dayStart = () => `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;

async function usedToday(env) {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM generations WHERE created_at >= ?').bind(dayStart()).first();
  return row?.n ?? 0;
}

export async function aiStatus(request, env) {
  await requireSession(request, env);
  const cfg = aiConfig(env);
  return json({
    configured: cfg.configured,
    provider: cfg.provider || 'gemini',
    model: cfg.model,
    limits: NEWS_LIMITS,
    dailyLimit: dailyLimit(env),
    usedToday: await usedToday(env),
  });
}

function videoAssetId(video) {
  if (!video) return null;
  if (typeof video.asset === 'string' && /^[a-f0-9]{32}$/.test(video.asset)) return video.asset;
  return /^\/media\/([a-f0-9]{32})\.mp4$/.exec(video.src || '')?.[1] || null;
}

export async function createGeneration(request, env) {
  const session = await requireSession(request, env, {write: true});
  const body = await readJson(request, 4096);
  const key = typeof body.article === 'string' ? body.article : '';
  if (!KEY.test(key)) throw new HttpError(400, 'Unknown article.');
  const cfg = aiConfig(env);
  if (!cfg.configured) {
    throw new HttpError(503, 'AI drafts are not set up yet: the AI key is missing. Your article is saved; you can write it by hand, or ask your administrator to add the key.', {code: 'ai_not_configured'});
  }

  // The saved draft, not what the browser says: what is generated from is
  // exactly what is kept (and can be retried after a failure).
  const doc = await env.DB.prepare("SELECT data FROM documents WHERE id = 'news'").first();
  const article = doc && JSON.parse(doc.data).articles?.find(a => a._key === key);
  if (!article) throw new HttpError(404, 'This article is not saved yet. Wait for “Saved”, then try again.');
  const url = article.source?.url || '';
  const caption = (article.source?.caption || '').trim();
  const assetId = videoAssetId(article.source?.video);
  const problems = [];
  if (!isInstagramPost(url)) problems.push('Paste the link of the Instagram post.');
  if (!assetId && !caption) problems.push('Attach the video or paste the caption (both is best).');
  if (caption.length > NEWS_LIMITS.captionChars) problems.push(`The caption is longer than ${NEWS_LIMITS.captionChars} characters.`);
  let video = null;
  if (assetId) {
    const asset = await env.DB.prepare('SELECT id, kind, mime, bytes FROM assets WHERE id = ?').bind(assetId).first();
    if (!asset || asset.kind !== 'video') problems.push('The video is no longer in the media library. Attach it again.');
    else if (asset.bytes > NEWS_LIMITS.videoBytes) problems.push('The video is larger than 80 MB.');
    else video = {asset: asset.id, bytes: asset.bytes, mime: asset.mime};
  }
  if (problems.length) throw new HttpError(422, problems.join(' '), {problems});

  const running = await env.DB.prepare("SELECT id FROM generations WHERE article_key = ? AND status = 'running' AND started_at > ?")
    .bind(key, new Date(Date.now() - STALE_MS).toISOString()).first();
  if (running) throw new HttpError(409, 'A draft is already being generated for this article. Please wait for it to finish.');
  const limit = dailyLimit(env);
  if (await usedToday(env) >= limit) throw new HttpError(429, `The daily limit of ${limit} AI drafts is reached. It resets at midnight (UTC); you can keep writing by hand meanwhile.`, {code: 'ai_daily_limit'});

  const id = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
  const t = now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM generations WHERE created_at < ?').bind(new Date(Date.now() - KEEP_DAYS * 86400000).toISOString()),
    env.DB.prepare("UPDATE generations SET status = 'failed', error = ?, finished_at = ? WHERE article_key = ? AND status = 'queued'")
      .bind(JSON.stringify({message: 'Replaced by a newer request.', code: 'replaced'}), t, key),
    env.DB.prepare("INSERT INTO generations (id, article_key, user_id, status, input, model, created_at) VALUES (?, ?, ?, 'queued', ?, ?, ?)")
      .bind(id, key, session.user.id, JSON.stringify({url, caption, video}), cfg.model, t),
  ]);
  const exp = Date.now() + TOKEN_TTL;
  return json({
    generation: {id, status: 'queued', createdAt: t},
    token: await makeScopedToken(env, 'gen', id, session.user.id, exp),
    base: new URL(request.url).origin,
    material: {video: Boolean(video), caption: Boolean(caption)},
  }, 201);
}

function publicJob(row) {
  if (!row) return null;
  const input = JSON.parse(row.input || '{}');
  return {
    id: row.id,
    status: row.status,
    model: row.model,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
    material: {video: Boolean(input.video), caption: Boolean(input.caption)},
    result: row.result ? JSON.parse(row.result) : null,
    error: row.error ? JSON.parse(row.error) : null,
    usage: row.usage ? JSON.parse(row.usage) : null,
  };
}

export async function latestGeneration(request, env) {
  await requireSession(request, env);
  const key = new URL(request.url).searchParams.get('article') || '';
  if (!KEY.test(key)) throw new HttpError(400, 'Unknown article.');
  let row = await env.DB.prepare('SELECT * FROM generations WHERE article_key = ? ORDER BY created_at DESC LIMIT 1').bind(key).first();
  // A run cut off (tab closed for good, Worker stopped) is reported as such.
  const startedLongAgo = row?.status === 'running' && Date.parse(row.started_at) < Date.now() - STALE_MS;
  const neverStarted = row?.status === 'queued' && Date.parse(row.created_at) < Date.now() - TOKEN_TTL;
  if (startedLongAgo || neverStarted) {
    const error = JSON.stringify({message: 'The generation was interrupted. Your link, caption and video are saved: try again.', code: 'interrupted', retry: true});
    await env.DB.prepare('UPDATE generations SET status = ?, error = ?, finished_at = ? WHERE id = ? AND status = ?').bind('failed', error, now(), row.id, row.status).run();
    row = {...row, status: 'failed', error};
  }
  return json({generation: publicJob(row)});
}

/* The work itself. Never throws: the outcome is written to the job. */
export async function executeGeneration(env, row, {fetchImpl = fetch, wait} = {}) {
  const cfg = aiConfig(env);
  const input = JSON.parse(row.input);
  let file = null;
  let status = 'failed';
  let result = null;
  let error = null;
  let usage = null;
  try {
    if (!cfg.configured) throw new GenerationError('AI drafts are not set up yet: the AI key is missing.', {code: 'ai_not_configured', retry: false});
    if (cfg.provider === 'openrouter') {
      // One request; the video is read from R2 again for each attempt.
      const openVideo = input.video && (async () => {
        const obj = await env.MEDIA.get(`public/${input.video.asset}.mp4`);
        if (!obj) throw new GenerationError('The video is no longer in the media library. Attach it again.', {code: 'video_missing', retry: false});
        return {body: obj.body, size: obj.size, mime: 'video/mp4'};
      });
      const out = await generateDraftOpenRouter(cfg, {openVideo, caption: input.caption, url: input.url}, {fetchImpl});
      result = {...out.draft, seconds: null};
      usage = out.usage;
      status = 'done';
    } else {
      if (input.video) {
        const obj = await env.MEDIA.get(`public/${input.video.asset}.mp4`);
        if (!obj) throw new GenerationError('The video is no longer in the media library. Attach it again.', {code: 'video_missing', retry: false});
        let body = obj.body;
        // Workers send a stream with its length only through FixedLengthStream.
        if (typeof FixedLengthStream === 'function') {
          const fixed = new FixedLengthStream(obj.size);
          obj.body.pipeTo(fixed.writable).catch(() => {});
          body = fixed.readable;
        }
        file = await uploadFile(cfg, {body, size: obj.size, mime: 'video/mp4', name: `aringleb-${row.id}`}, {fetchImpl});
        file = await waitActive(cfg, file, {fetchImpl, ...(wait ? {wait} : {})});
        const seconds = videoSeconds(file);
        if (seconds != null && seconds > NEWS_LIMITS.videoSeconds + 1) {
          throw new GenerationError(`The video is ${Math.round(seconds)} seconds long; the limit is ${NEWS_LIMITS.videoSeconds / 60} minutes. Trim it, or attach only the caption.`, {code: 'video_too_long', retry: false});
        }
        input.seconds = seconds;
      }
      const out = await generateDraft(cfg, {file, caption: input.caption, url: input.url}, {fetchImpl});
      result = {...out.draft, seconds: input.seconds ?? null};
      usage = out.usage;
      status = 'done';
    }
  } catch (err) {
    if (!(err instanceof GenerationError)) console.error('Generation failed', err?.stack || err);
    error = err instanceof GenerationError
      ? {message: err.message, code: err.code, retry: err.retry}
      : {message: 'Something went wrong while generating. Your material is saved: please try again.', code: 'ai_failed', retry: true};
  } finally {
    if (file) await deleteFile(cfg, file, {fetchImpl});
  }
  await env.DB.prepare('UPDATE generations SET status = ?, result = ?, error = ?, usage = ?, finished_at = ? WHERE id = ?')
    .bind(status, result && JSON.stringify(result), error && JSON.stringify(error), usage && JSON.stringify(usage), now(), row.id).run();
  await audit(env, row.user_id, 'generate', `article ${row.article_key}: ${status}${error ? ` (${error.code})` : ''}`);
  return publicJob({...row, status, result: result && JSON.stringify(result), error: error && JSON.stringify(error), usage: usage && JSON.stringify(usage), finished_at: now()});
}

export async function runGeneration(request, env, id, ctx) {
  const userId = await checkScopedToken(env, request, 'gen', id);
  const row = await env.DB.prepare('SELECT * FROM generations WHERE id = ?').bind(id).first();
  if (!row || row.user_id !== userId) throw new HttpError(404, 'This generation no longer exists.');
  // Only one run per job, even if the request is sent twice.
  const claim = await env.DB.prepare("UPDATE generations SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued'").bind(now(), id).run();
  if (!claim.meta.changes) throw new HttpError(409, 'This generation has already run.');
  const work = executeGeneration(env, row);
  // If the tab is closed, the work goes on a little longer and its result is
  // still stored for the editor to pick up.
  ctx?.waitUntil?.(work);
  // The answer starts at once and a space is sent every 15 s until the
  // result follows (leading spaces are valid JSON), so no proxy or browser
  // gives up on a connection that is silent for a minute or two.
  const {readable, writable} = new TransformStream();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const keepAlive = setInterval(() => { writer.write(enc.encode(' ')).catch(() => {}); }, 15000);
  work.then(job => writer.write(enc.encode(JSON.stringify({generation: job}))))
    .catch(() => {})
    .finally(() => { clearInterval(keepAlive); writer.close().catch(() => {}); });
  return new Response(readable, {headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'}});
}
