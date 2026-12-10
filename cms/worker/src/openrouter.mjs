/* OpenRouter client for "Generate Draft" (News): the same prompt, answer
   shape and checks as gemini.mjs, sent in ONE request through OpenRouter to
   a Google Gemini model. Used instead of gemini.mjs when OPENROUTER_API_KEY
   is set (news.mjs, aiConfig).

   Why a Gemini model (OpenRouter and OpenAI documentation, read 2026-12-09):
   on OpenRouter only Google Gemini models take a video, and Google processes
   both its sound and its frames (1 per second by default). No OpenAI model
   takes a video: that would need the audio and frames extracted first.

   The video: OpenRouter takes a video that is not a YouTube link only as
   base64 inside the JSON (a `video_url` part with a data: URL). It is
   streamed from R2 and encoded piece by piece, never held whole in memory,
   and sent with its exact length. Encoding costs CPU, unlike the Gemini route
   (raw bytes): measured in workerd on a laptop, ~10 ms for 8 MB, ~40 ms for
   30 MB, ~190 ms for 80 MB, over the 10 ms of Workers Free. So this route
   needs Workers Paid for a real Reel (cms/README.md, "News: AI drafts").

   Size: Google AI Studio takes up to 100 MB inline per request, Google Vertex
   256 MB per part; a request larger than ~95 MB is sent to Vertex only.

   Settings:
     OPENROUTER_API_KEY   secret; when set, this route is used
     OPENROUTER_MODEL     default google/gemini-3.8-flash
     OPENROUTER_API_BASE + ALLOW_TEST_AI_BASE=true: a local fake server, for
                          the tests only (as in gemini.mjs). */

import {SYSTEM_PROMPT, JSON_SHAPE, RESPONSE_SCHEMA, sourceText, parseDraft, estimateCost, call, GenerationError} from './gemini.mjs';

export const DEFAULT_OPENROUTER_MODEL = 'google/gemini-3.8-flash';
const OPENROUTER = 'https://openrouter.ai';
// Google AI Studio's inline limit is 100 MB per request; kept under it.
export const AI_STUDIO_MAX_BYTES = 95e6;

export function openrouterConfig(env) {
  const model = /^[a-z0-9][a-z0-9._-]{1,40}\/[a-z0-9][a-z0-9.:_-]{1,80}$/.test(env.OPENROUTER_MODEL || '') ? env.OPENROUTER_MODEL : DEFAULT_OPENROUTER_MODEL;
  let base = OPENROUTER;
  if (env.OPENROUTER_API_BASE && env.ALLOW_TEST_AI_BASE === 'true') {
    try {
      const u = new URL(env.OPENROUTER_API_BASE);
      if (u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname)) base = u.origin;
    } catch { /* ignored: OpenRouter is used */ }
  }
  const key = typeof env.OPENROUTER_API_KEY === 'string' ? env.OPENROUTER_API_KEY.trim() : '';
  return {provider: 'openrouter', key, model, base, configured: key.length >= 10};
}

/* ------------------------------------------------------------ base64 */

const toBase64 = typeof Uint8Array.prototype.toBase64 === 'function'
  ? bytes => bytes.toBase64() // native in workerd (ES2026)
  : bytes => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };

export const base64Length = bytes => 4 * Math.ceil(bytes / 3);

/* Bytes in, base64 text (as bytes) out, in step with the stream: each piece
   is encoded whole up to a multiple of 3 bytes, the rest carried over. */
export function base64Stream() {
  const enc = new TextEncoder();
  let rest = new Uint8Array(0);
  return new TransformStream({
    transform(chunk, controller) {
      let bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      let out = '';
      if (rest.length) {
        const need = 3 - rest.length;
        const joined = new Uint8Array(rest.length + Math.min(need, bytes.length));
        joined.set(rest);
        joined.set(bytes.subarray(0, need), rest.length);
        bytes = bytes.subarray(need);
        if (joined.length < 3) { rest = joined; return; }
        out = toBase64(joined);
      }
      const whole = bytes.length - (bytes.length % 3);
      out += toBase64(bytes.subarray(0, whole));
      rest = bytes.slice(whole);
      if (out) controller.enqueue(enc.encode(out));
    },
    flush(controller) {
      if (rest.length) controller.enqueue(enc.encode(toBase64(rest)));
    },
  });
}

/* ------------------------------------------------------------ the request */

export function buildChatRequest({hasVideo, caption, url, videoUrl, model, minimal = false, vertexOnly = false}) {
  const content = [{type: 'text', text: sourceText({hasVideo, caption, url})}];
  if (hasVideo) content.unshift({type: 'video_url', video_url: {url: videoUrl}});
  return {
    model,
    messages: [
      // The answer's shape is also described in words, in case a provider
      // ignores the schema.
      {role: 'system', content: `${SYSTEM_PROMPT}\n\n${JSON_SHAPE}`},
      {role: 'user', content},
    ],
    ...(minimal ? {} : {response_format: {type: 'json_schema', json_schema: {name: 'article_draft', strict: true, schema: RESPONSE_SCHEMA}}}),
    max_completion_tokens: 8192,
    ...(vertexOnly ? {provider: {only: ['google-vertex']}} : {}),
  };
}

const concatStreams = (head, middle, tail) => {
  let reader = null;
  let stage = 0;
  return new ReadableStream({
    async pull(controller) {
      if (stage === 0) { stage = 1; reader = middle.getReader(); controller.enqueue(head); return; }
      if (stage === 1) {
        const {done, value} = await reader.read();
        if (!done) { controller.enqueue(value); return; }
        stage = 2;
      }
      controller.enqueue(tail);
      controller.close();
    },
    cancel(reason) { return reader?.cancel(reason); },
  });
};

/* The request body. With a video: a stream of exactly `length` bytes, the
   JSON around the video's base64 text. */
export function chatBody({video, caption, url, model, minimal}) {
  const enc = new TextEncoder();
  if (!video) {
    const text = JSON.stringify(buildChatRequest({hasVideo: false, caption, url, model, minimal}));
    return {body: text, length: enc.encode(text).length, vertexOnly: false};
  }
  const marker = `@@video-${crypto.randomUUID()}@@`;
  const probe = JSON.stringify(buildChatRequest({hasVideo: true, caption, url, videoUrl: marker, model, minimal}));
  const vertexOnly = probe.length + base64Length(video.size) > AI_STUDIO_MAX_BYTES;
  const parts = JSON.stringify(buildChatRequest({hasVideo: true, caption, url, videoUrl: marker, model, minimal, vertexOnly})).split(marker);
  if (parts.length !== 2) throw new GenerationError('Something went wrong while preparing the request. Please try again.');
  const head = enc.encode(`${parts[0]}data:${video.mime || 'video/mp4'};base64,`);
  const tail = enc.encode(parts[1]);
  const length = head.length + base64Length(video.size) + tail.length;
  let body = concatStreams(head, video.body.pipeThrough(base64Stream()), tail);
  // Workers send a stream with its length only through FixedLengthStream.
  if (typeof FixedLengthStream === 'function') {
    const fixed = new FixedLengthStream(length);
    body.pipeTo(fixed.writable).catch(() => {});
    body = fixed.readable;
  }
  return {body, length, vertexOnly};
}

/* ------------------------------------------------------------ the answer */

function failure(status, message) {
  if (status === 401) return new GenerationError('The AI key is not valid. Please tell your administrator.', {code: 'ai_key', retry: false});
  if (status === 402) return new GenerationError('The AI account has no credit left. Please tell your administrator.', {code: 'ai_credit', retry: false});
  if (status === 403) return new GenerationError('The AI service refused this request (permissions or its content filter). Write this article by hand, or tell your administrator.', {code: 'ai_blocked', retry: false});
  if (status === 408 || status === 524) return new GenerationError('The AI service took too long. Please try again.', {code: 'ai_timeout'});
  if (status === 413) return new GenerationError('The video is too large for the AI service. Export it smaller, or attach only the caption.', {code: 'video_too_large', retry: false});
  if (status === 429) return new GenerationError('The AI service is busy or its quota is used up. Please try again in a few minutes.', {code: 'ai_quota'});
  if (status >= 500) return new GenerationError('The AI service had a problem. Please try again in a minute.', {code: 'ai_unavailable'});
  if (/no endpoints? found/i.test(message)) return new GenerationError('No AI provider can take this request right now. Please tell your administrator.', {code: 'ai_rejected', retry: false});
  return new GenerationError('The AI service could not process this request. Please try again; if it keeps failing, tell your administrator.', {code: 'ai_rejected'});
}

export function chatUsage(u, model, at = new Date().toISOString()) {
  const usage = u && typeof u === 'object' ? u : {};
  const input = Number(usage.prompt_tokens) || 0;
  const output = Number(usage.completion_tokens) || 0;
  const byModality = Object.fromEntries(Object.entries(usage.prompt_tokens_details || {})
    .filter(([k, v]) => /_tokens$/.test(k) && Number.isFinite(v)).map(([k, v]) => [k.replace(/_tokens$/, ''), v]));
  const reasoning = Number(usage.completion_tokens_details?.reasoning_tokens) || 0;
  // What OpenRouter charged when it says so, otherwise Google's list price.
  const charged = Number.isFinite(usage.cost) ? Math.round(usage.cost * 10000) / 10000 : null;
  return {input, output, reasoning, byModality, costUsd: charged ?? estimateCost(model.replace(/^google\//, ''), input, output, at), costReported: charged != null};
}

const textOf = content => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter(p => typeof p?.text === 'string').map(p => p.text).join('') : '');

/* The draft. `openVideo()` gives a fresh {body, size, mime} from R2 for each
   attempt; a request refused as malformed is retried once without the
   response schema (the prompt describes the JSON). */
export async function generateDraftOpenRouter(cfg, {openVideo, caption, url}, {fetchImpl = fetch, at} = {}) {
  const send = async minimal => {
    const video = openVideo ? await openVideo() : null;
    const {body, length} = chatBody({video, caption, url, model: cfg.model, minimal});
    return call(fetchImpl, `${cfg.base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: {Authorization: `Bearer ${cfg.key}`, 'Content-Type': 'application/json', 'Content-Length': String(length)},
      body,
      ...(typeof body === 'string' ? {} : {duplex: 'half'}),
      timeout: 240000,
    }, 'writing the draft', failure);
  };
  let res;
  let minimal = false;
  try {
    res = await send(false);
  } catch (err) {
    if (err.status !== 400) throw err;
    minimal = true;
    res = await send(true);
  }
  const data = await res.json().catch(() => null);
  if (data?.error) throw failure(Number(data.error.code) || 502, String(data.error.message || ''));
  const choice = data?.choices?.[0];
  if (!choice) throw new GenerationError('The AI did not return an article. Please try again.');
  if (choice.error) throw failure(Number(choice.error.code) || 502, String(choice.error.message || ''));
  if (choice.finish_reason === 'content_filter') throw new GenerationError('The AI declined to write about this material (its safety filter). Write this article by hand.', {code: 'ai_blocked', retry: false});
  if (choice.finish_reason === 'error') throw failure(502, '');
  const text = textOf(choice.message?.content);
  if (choice.finish_reason === 'length' && !text.trim().endsWith('}')) throw new GenerationError('The AI’s answer was cut off. Please try again.');
  return {draft: parseDraft(text), usage: {...chatUsage(data.usage, cfg.model, at), schemaFallback: minimal || undefined}};
}
