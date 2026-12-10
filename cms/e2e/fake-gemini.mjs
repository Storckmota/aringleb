/* A local stand-in for the Gemini API (Files API + generateContent), and
   for OpenRouter's chat completions, for the "news" test group: no network,
   no key, no cost. The Worker reaches it only because the test settings
   allow a local AI address (GEMINI_API_BASE / OPENROUTER_API_BASE with
   ALLOW_TEST_AI_BASE=true); production always uses Google or OpenRouter.

   It checks what the Worker sends the way Google documents it (resumable
   upload headers, the key in a header, the video referenced by the file it
   uploaded, the JSON schema) and answers like Google. `fake.failNext` makes
   the next generateContent fail, to test recovery. */

import http from 'node:http';

export const FAKE_GEMINI = 'http://127.0.0.1:4190';
export const FAKE_KEY = 'e2e-fake-gemini-key-not-a-secret';
export const FAKE_OPENROUTER_KEY = 'e2e-fake-openrouter-key-not-a-secret';

export const fake = {
  requests: [],          // every request: {method, url, headers}
  uploads: [],           // {bytes, declared, mime}
  deleted: [],
  generations: [],       // the parsed generateContent bodies
  chats: [],             // OpenRouter: {model, body (video replaced by its size), videoBytes, contentLength}
  failNext: [],          // e.g. [503] → the next generateContent answers 503
  duration: '137.1s',
  problems: [],          // anything the Worker sent that Google would refuse
  answer: {
    title: 'Miami’s dining squeeze | Why mid-tier restaurants are closing',
    summary: 'Alexander Ringleb says rising costs are squeezing Miami’s mid-priced restaurants.',
    paragraphs: [
      'Alexander Ringleb says Miami’s mid-tier restaurants are under pressure from rising rents and costs.',
      'In the video, he describes how owners are adjusting menus and staffing to stay open.',
      'Ringleb argues the city risks losing the neighborhood places that give it character.',
    ],
    checks: ['Confirm the rent figures mentioned in the video.', 'Check the spelling of the restaurant names shown on screen.'],
    material: {speech: 'Ringleb talks about restaurant closures and costs.', onScreenText: 'Title cards about rent increases.', visuals: 'Ringleb speaking to camera in a restaurant.'},
  },
};

const files = new Map();
let n = 0;

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, {'Content-Type': 'application/json', ...headers});
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, FAKE_GEMINI);
  fake.requests.push({method: req.method, url: url.href, headers: req.headers});
  if (url.href.includes(FAKE_KEY) || url.href.includes(FAKE_OPENROUTER_KEY)) fake.problems.push('the API key was sent in an address');
  const keyOk = req.headers['x-goog-api-key'] === FAKE_KEY;
  try {
    // 1. start a resumable upload
    if (req.method === 'POST' && url.pathname === '/upload/v1beta/files' && !url.searchParams.has('upload_id')) {
      if (!keyOk) return send(res, 400, {error: {code: 400, message: 'API key not valid. Please pass a valid API key.'}});
      if (req.headers['x-goog-upload-protocol'] !== 'resumable' || req.headers['x-goog-upload-command'] !== 'start') fake.problems.push('upload start headers');
      const declared = Number(req.headers['x-goog-upload-header-content-length']);
      const mime = req.headers['x-goog-upload-header-content-type'];
      await readBody(req);
      const id = `up${++n}`;
      files.set(id, {declared, mime});
      return send(res, 200, '', {'x-goog-upload-url': `${FAKE_GEMINI}/upload/v1beta/files?upload_id=${id}&upload_protocol=resumable`});
    }
    // 2. the bytes
    if (req.method === 'POST' && url.pathname === '/upload/v1beta/files') {
      const up = files.get(url.searchParams.get('upload_id'));
      if (!up) return send(res, 404, {error: {message: 'unknown upload'}});
      if (req.headers['x-goog-upload-command'] !== 'upload, finalize' || req.headers['x-goog-upload-offset'] !== '0') fake.problems.push('upload finalize headers');
      const body = await readBody(req);
      fake.uploads.push({bytes: body.length, declared: up.declared, mime: up.mime, contentLength: Number(req.headers['content-length'])});
      if (body.length !== up.declared) return send(res, 400, {error: {message: 'size mismatch'}});
      const name = `files/f${++n}`;
      const file = {name, uri: `${FAKE_GEMINI}/v1beta/${name}`, mimeType: up.mime, sizeBytes: String(body.length), state: 'PROCESSING', polls: 0};
      files.set(name, file);
      return send(res, 200, {file: {...file, polls: undefined}});
    }
    // 3. processing state
    if (url.pathname.startsWith('/v1beta/files/')) {
      const name = url.pathname.slice('/v1beta/'.length);
      const file = files.get(name);
      if (!keyOk) return send(res, 403, {error: {message: 'forbidden'}});
      if (!file) return send(res, 404, {error: {message: 'not found'}});
      if (req.method === 'DELETE') {
        files.delete(name);
        fake.deleted.push(name);
        return send(res, 200, {});
      }
      file.polls++;
      if (file.polls >= 2) {
        file.state = 'ACTIVE';
        file.videoMetadata = {videoDuration: fake.duration};
      }
      return send(res, 200, {...file, polls: undefined});
    }
    // OpenRouter: one chat completion, the video inside as a data: URL.
    if (req.method === 'POST' && url.pathname === '/api/v1/chat/completions') {
      if (req.headers.authorization !== `Bearer ${FAKE_OPENROUTER_KEY}`) return send(res, 401, {error: {code: 401, message: 'No auth credentials found'}});
      const raw = await readBody(req);
      const body = JSON.parse(raw);
      const content = body.messages?.[1]?.content || [];
      const video = content.find(p => p.type === 'video_url');
      let videoBytes = 0;
      if (video) {
        const m = /^data:video\/mp4;base64,([A-Za-z0-9+/]*={0,2})$/.exec(video.video_url?.url || '');
        if (!m) fake.problems.push('the video is not a base64 data URL');
        else videoBytes = Buffer.from(m[1], 'base64').length;
        video.video_url.url = `[${videoBytes} bytes]`;
      }
      fake.chats.push({model: body.model, body, videoBytes, contentLength: Number(req.headers['content-length']), received: raw.length});
      if (body.messages?.[0]?.role !== 'system' || !body.messages[0].content) fake.problems.push('no system message');
      if (!content.some(p => p.type === 'text' && p.text)) fake.problems.push('no text part');
      if (body.response_format && body.response_format.type !== 'json_schema') fake.problems.push('response_format');
      if (fake.failNext.length) {
        const status = fake.failNext.shift();
        return send(res, status, {error: {code: status, message: 'Provider returned error'}});
      }
      return send(res, 200, {
        id: `gen-${++n}`, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: body.model,
        choices: [{index: 0, finish_reason: 'stop', message: {role: 'assistant', content: JSON.stringify(fake.answer)}}],
        usage: {prompt_tokens: 43200, completion_tokens: 2500, total_tokens: 45700, cost: 0.0418, completion_tokens_details: {reasoning_tokens: 1600}},
      });
    }
    // 4. the draft
    const gen = /^\/v1beta\/models\/([a-z0-9.-]+):generateContent$/.exec(url.pathname);
    if (req.method === 'POST' && gen) {
      if (!keyOk) return send(res, 400, {error: {code: 400, message: 'API key not valid. Please pass a valid API key.'}});
      const body = JSON.parse(await readBody(req));
      fake.generations.push({model: gen[1], body});
      const parts = body.contents?.[0]?.parts || [];
      const video = parts.find(p => p.fileData);
      if (video) {
        const file = [...files.values()].find(f => f.uri === video.fileData.fileUri);
        if (!file || file.state !== 'ACTIVE') fake.problems.push('generateContent referenced a file that is not ACTIVE');
      }
      if (!body.systemInstruction?.parts?.[0]?.text) fake.problems.push('no system instruction');
      if (body.generationConfig?.responseMimeType !== 'application/json') fake.problems.push('no JSON answer requested');
      if (fake.failNext.length) {
        const status = fake.failNext.shift();
        return send(res, status, {error: {code: status, message: 'The model is overloaded. Please try again later.', status: 'UNAVAILABLE'}});
      }
      return send(res, 200, {
        candidates: [{content: {role: 'model', parts: [{text: JSON.stringify(fake.answer)}]}, finishReason: 'STOP'}],
        usageMetadata: {promptTokenCount: 43200, candidatesTokenCount: 900, thoughtsTokenCount: 1600, totalTokenCount: 45700, promptTokensDetails: [{modality: 'VIDEO', tokenCount: 35000}, {modality: 'AUDIO', tokenCount: 4400}, {modality: 'TEXT', tokenCount: 3800}]},
        modelVersion: gen[1],
      });
    }
    send(res, 404, {error: {message: `no route ${req.method} ${url.pathname}`}});
  } catch (err) {
    fake.problems.push(`server error: ${err.message}`);
    send(res, 500, {error: {message: err.message}});
  }
});

export function startFakeGemini() {
  return new Promise((resolve, reject) => {
    server.once('error', err => reject(new Error(`Port 4190 is busy (${err.code}); stop the process using it and run again.`)));
    server.listen(4190, '127.0.0.1', resolve);
  });
}

export const stopFakeGemini = () => server.close();
