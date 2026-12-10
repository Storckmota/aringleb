/* News: "Create an Article" (the first screen after signing in), the list
   of articles and the article editor with "Generate Draft".

   An article lives in the "news" document like any page content: it saves
   as you type, has History, and reaches the website only when it is marked
   "On the website" and the site is published with the Publish button.
   "Generate Draft" asks the CMS server for a suggestion (worker/src/news.mjs)
   and puts it into the draft; it never publishes anything. */

import {api, ApiError} from './api.js';
import {h, icon, toast, dialog, confirmDialog, formatBytes} from './ui.js';
import {getIn, clone, newItem, fieldAt, relTime} from './model.js';
import {renderNode} from './forms.js';
import {uploadVideo, uploadImage, assetToImageValue, dropZone, progressBar, ACCEPT_VIDEO} from './media.js';
import {MAX_ARTICLES} from '../../shared/schema.mjs';
import {isInstagramPost, slugify, uniqueSlug, todayIso, articlePath, dateLabel} from '../../shared/news.mjs';

const MAX_SECONDS = 180;
const CAPTION_MAX = 2200;
const fmtTime = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/* Duration from the file itself, before anything is uploaded. */
function videoDuration(file) {
  return new Promise(resolve => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    let settled = false;
    const done = d => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(d);
    };
    v.preload = 'metadata';
    v.muted = true;
    v.onloadedmetadata = () => done(Number.isFinite(v.duration) ? v.duration : null);
    v.onerror = () => done(null);
    setTimeout(() => done(null), 15000);
    v.src = url;
  });
}

/* The frame on screen, cropped to the cover's 16:9 from the middle. */
async function frameToFile(video) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) throw new Error('Play the video to the moment you want, then try again.');
  const target = 16 / 9;
  let sx = 0, sy = 0, sw = vw, sh = vh;
  if (vw / vh > target) { sw = Math.round(vh * target); sx = Math.round((vw - sw) / 2); }
  else { sh = Math.round(vw / target); sy = Math.round((vh - sh) / 2); }
  const scale = Math.min(1, 1600 / sw);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  canvas.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.9));
  if (!blob) throw new Error('This frame could not be captured. Please upload a photo instead.');
  return new File([blob], 'video-frame.jpg', {type: 'image/jpeg'});
}

export function createNews({state, store, view, flushSaves, updateStatus}) {
  const listNode = () => fieldAt('news', 'articles');
  const articles = () => state.docs.news?.articles || [];
  const indexOf = key => articles().findIndex(a => a._key === key);
  const pathOf = key => `articles.${indexOf(key)}`;
  const get = key => articles()[indexOf(key)];

  let aiCache = null;
  const aiStatus = async (fresh = false) => {
    if (!aiCache || fresh) aiCache = api('/api/news/ai').catch(() => null);
    return aiCache;
  };

  function createArticle() {
    const list = clone(articles());
    if (list.length >= MAX_ARTICLES) {
      toast(`There can be at most ${MAX_ARTICLES} articles. Delete an old draft first.`, {kind: 'error'});
      return null;
    }
    const item = newItem(listNode());
    item.date = todayIso();
    list.unshift(item);
    store.set('news', 'articles', list);
    return item._key;
  }

  function setArticle(key, article, opts = {}) {
    store.set('news', pathOf(key), article, opts);
  }

  /* ------------------------------------------------------------ list */

  function articlesScreen() {
    view.title.textContent = 'Articles';
    document.title = 'Articles · Aringleb CMS';
    view.main.className = 'main main--screen';
    const box = h('div', {class: 'screen'});
    const render = () => {
      const list = articles();
      const live = list.filter(a => a.status === 'live').length;
      box.replaceChildren(
        h('div', {class: 'screen-head screen-head--row'},
          h('div', {}, h('h1', {text: 'Articles'}),
            h('p', {class: 'muted', text: `${list.length} article${list.length === 1 ? '' : 's'} · ${live} on the website. They are listed on the Press page, in the Blog section, each with its own page.`})),
          h('a', {class: 'btn btn--primary', href: '#/news/new'}, icon('plus'), 'Create an Article')),
        list.length
          ? h('ol', {class: 'hist news-list'}, list.map(a => h('li', {},
            h('div', {},
              h('strong', {text: a.title || 'Untitled draft'}),
              h('span', {class: 'muted', text: [a.status === 'live' ? 'On the website (after publishing)' : 'Draft', a.date ? dateLabel(a.date) : null, a.status === 'live' && a.slug ? `aringleb.com${articlePath(a)}` : null].filter(Boolean).join(' · ')})),
            h('span', {class: `pill${a.status === 'live' ? ' pill--live' : ''}`, text: a.status === 'live' ? 'On the website' : 'Draft'}),
            h('a', {class: 'btn btn--sm', href: `#/news/${a._key}`}, 'Edit'))))
          : h('p', {class: 'callout', text: 'No articles yet. Press “Create an Article” to start one from an Instagram post.'}));
    };
    view.rerenderScreen = render;
    view.main.replaceChildren(box);
    render();
  }

  /* ------------------------------------------------------------ editor */

  function articleScreen(routeKey) {
    let key = routeKey && indexOf(routeKey) >= 0 ? routeKey : null;
    const isNew = !routeKey;
    view.main.className = 'main main--screen';
    const box = h('div', {class: 'screen screen--form screen--article'});
    view.main.replaceChildren(box);
    const setTitle = () => {
      const t = isNew ? 'Create an Article' : 'Edit article';
      view.title.textContent = t;
      document.title = `${t} · Aringleb CMS`;
    };
    setTitle();
    if (routeKey && !key) {
      box.append(h('div', {class: 'screen-head'}, h('h1', {text: 'Article not found'})),
        h('p', {class: 'callout', text: 'This article was deleted, or restored away in History.'}),
        h('a', {class: 'btn', href: '#/news'}, 'All articles'));
      return;
    }

    // Created on the first link, caption or video, so the material is saved
    // from the first moment and the address bar then reopens this article.
    const ensure = () => {
      if (key && indexOf(key) >= 0) return key;
      key = createArticle();
      if (key) history.replaceState(null, '', `#/news/${key}`);
      renderArticle();
      return key;
    };

    let generation = null;   // latest job from the server
    let busy = false;
    let previous = null;     // the text before the last suggestion was applied

    const head = h('div', {class: 'screen-head'},
      h('div', {}, h('h1', {text: isNew ? 'Create an Article' : 'Edit article'}),
        h('p', {class: 'muted', text: 'Paste the Instagram post, attach its video and caption, and press “Generate Draft”. You review and edit the suggestion; the article reaches the website only when you set it to “On the website” and press Publish.'})));
    const aiNote = h('div', {class: 'ai-note', 'aria-live': 'polite'});
    const sourceCard = h('section', {class: 'news-card', 'aria-labelledby': 'news-step-1'});
    const genCard = h('section', {class: 'news-card news-card--gen', 'aria-labelledby': 'news-step-2', 'aria-live': 'polite'});
    const articleCard = h('section', {class: 'news-card', 'aria-labelledby': 'news-step-3'});
    const publishCard = h('section', {class: 'news-card', 'aria-labelledby': 'news-step-4'});
    box.append(head, aiNote, sourceCard, genCard, articleCard, publishCard);

    /* ---- 1 · the Instagram post ---- */
    const urlInput = h('input', {id: 'news-url', class: 'input', type: 'url', inputmode: 'url', spellcheck: false, placeholder: 'https://www.instagram.com/reel/…', 'aria-describedby': 'news-url-hint news-url-err'});
    const urlErr = h('p', {class: 'field-error', id: 'news-url-err'});
    const captionInput = h('textarea', {id: 'news-caption', class: 'input', rows: 6, maxlength: CAPTION_MAX, 'aria-describedby': 'news-caption-hint'});
    const captionCount = h('span', {class: 'count'});
    const videoBox = h('div', {class: 'news-video-box'});
    const source = () => (key ? get(key)?.source : null) || {url: '', caption: '', video: null};
    urlInput.value = source().url || '';
    captionInput.value = source().caption || '';
    const countCaption = () => {
      captionCount.textContent = `${captionInput.value.length}/${CAPTION_MAX}`;
      captionCount.classList.toggle('is-near', captionInput.value.length > CAPTION_MAX * 0.9);
    };
    countCaption();
    urlInput.addEventListener('input', () => {
      const v = urlInput.value.trim();
      const ok = !v || isInstagramPost(v);
      urlErr.textContent = ok ? '' : 'Paste the link of one Instagram post or Reel, like https://www.instagram.com/reel/…/';
      urlInput.setAttribute('aria-invalid', ok ? 'false' : 'true');
      // Only a valid link is stored; a half-typed one stays in the box.
      if (ok && (v || key) && ensure()) store.set('news', `${pathOf(key)}.source.url`, v);
      paintGen();
    });
    captionInput.addEventListener('input', () => {
      countCaption();
      if ((captionInput.value || key) && ensure()) store.set('news', `${pathOf(key)}.source.caption`, captionInput.value);
      paintGen();
    });
    sourceCard.append(
      h('h2', {class: 'news-step', id: 'news-step-1'}, h('span', {class: 'news-step-n', text: '1'}), 'The Instagram post'),
      h('div', {class: 'field'}, h('label', {class: 'field-label', for: 'news-url', text: 'Link to the post'}), urlInput,
        h('p', {class: 'field-hint', id: 'news-url-hint', text: 'Kept as the source and shown on the article as “Original post on Instagram”. The AI does not open it: it uses the video and caption below.'}), urlErr),
      h('div', {class: 'field'}, h('span', {class: 'field-label', text: 'Video (MP4)'}), videoBox),
      h('div', {class: 'field'}, h('label', {class: 'field-label', for: 'news-caption'}, 'Caption', captionCount), captionInput,
        h('p', {class: 'field-hint', id: 'news-caption-hint', text: 'Paste the caption exactly as posted. It is used by the AI and kept with the draft; it is not shown on the website.'})));

    const paintVideo = () => {
      const v = source().video;
      const status = h('p', {class: 'pick-status', 'aria-live': 'polite'});
      const bar = progressBar();
      bar.hidden = true;
      const pick = async files => {
        const file = files[0];
        status.classList.remove('is-error');
        if (file.type !== 'video/mp4' && !/\.mp4$/i.test(file.name)) { status.textContent = 'Please choose an MP4 video.'; status.classList.add('is-error'); return; }
        status.textContent = 'Checking the video…';
        const secs = await videoDuration(file);
        if (secs != null && secs > MAX_SECONDS + 0.5) {
          status.textContent = `This video is ${fmtTime(secs)} long. The AI can use up to ${MAX_SECONDS / 60} minutes: trim it, or leave the video out and use the caption.`;
          status.classList.add('is-error');
          return;
        }
        bar.hidden = false;
        status.textContent = `Uploading ${formatBytes(file.size)}${secs ? ` · ${fmtTime(secs)}` : ''}…`;
        try {
          const asset = await uploadVideo(file, {onProgress: f => bar.set(f)});
          if (!ensure()) return;
          store.set('news', `${pathOf(key)}.source.video`, {src: asset.variants[0].url, asset: asset.id});
          paintVideo();
          paintGen();
          toast('Video attached.');
        } catch (err) {
          bar.hidden = true;
          status.textContent = `${err.message} Your link and caption are saved.`;
          status.classList.add('is-error');
        }
      };
      if (!v?.src) {
        videoBox.replaceChildren(dropZone({accept: ACCEPT_VIDEO, label: 'Attach the video', onFiles: pick}),
          h('p', {class: 'field-hint', text: `The post’s video as MP4: up to ${MAX_SECONDS / 60} minutes and 80 MB. Its sound and on-screen text help the AI most.`}), bar, status);
        return;
      }
      const player = h('video', {class: 'news-video', src: v.src, controls: true, preload: 'metadata', playsinline: true});
      const len = h('span', {class: 'muted small'});
      player.addEventListener('loadedmetadata', () => { if (Number.isFinite(player.duration)) len.textContent = fmtTime(player.duration); });
      const replace = h('input', {type: 'file', accept: ACCEPT_VIDEO, class: 'sr-only', onchange: () => replace.files.length && pick([...replace.files])});
      videoBox.replaceChildren(player,
        h('div', {class: 'news-video-tools'}, len,
          h('button', {type: 'button', class: 'btn btn--sm', title: 'Crop the frame on screen to 16:9 and use it as the cover photo', onclick: async e => {
            const btn = e.currentTarget;
            btn.disabled = true;
            try {
              const file = await frameToFile(player);
              const alt = get(key)?.title || '';
              const asset = await uploadImage(file, {alt});
              store.set('news', `${pathOf(key)}.cover`, assetToImageValue(asset, alt), {structural: true});
              toast(alt ? 'Cover photo set from the video.' : 'Cover photo set. Add its description under “Cover photo”.', {kind: 'ok'});
            } catch (err) { toast(err.message, {kind: 'error'}); }
            btn.disabled = false;
          }}, icon('image'), 'Use this frame as cover'),
          h('label', {class: 'btn btn--sm'}, replace, 'Replace video'),
          h('button', {type: 'button', class: 'btn btn--sm btn--ghost', onclick: async () => {
            if (!(await confirmDialog({title: 'Remove the video from this article?', message: 'It stays in the media library. The AI will then use the caption only.', confirm: 'Remove'}))) return;
            store.set('news', `${pathOf(key)}.source.video`, null);
            paintVideo();
            paintGen();
          }}, 'Remove')),
        bar, status);
    };
    paintVideo();

    /* ---- 2 · Generate Draft ---- */
    const paintAiNote = ai => {
      if (!ai) { aiNote.replaceChildren(); return; }
      if (!ai.configured) {
        aiNote.replaceChildren(h('p', {class: 'callout callout--warn'}, h('strong', {text: 'AI drafts are not set up yet. '}),
          'You can still create the article and write it yourself; your link, video and caption are saved. Ask your administrator to add the AI key to use “Generate Draft”.'));
      } else aiNote.replaceChildren();
    };

    async function generate() {
      if (busy) return;
      const k = ensure();
      if (!k) return;
      const a = get(k);
      const hasText = Boolean(a.title || a.summary || a.body);
      if (hasText && !(await confirmDialog({title: 'Replace the title and text?', message: 'The new suggestion replaces the current title, summary and text of this article. Until you leave this page, “Put back my text” restores them.', confirm: 'Generate and replace'}))) return;
      busy = true;
      generation = {status: 'running', startedHere: Date.now()};
      paintGen();
      try {
        await flushSaves(); // the server generates from the saved draft
        if (state.conflict) throw new Error('This article was changed somewhere else. Reload, then try again.');
        const job = await api('/api/news/generations', {method: 'POST', body: {article: k}});
        generation = {...job.generation, status: 'running', material: job.material, startedHere: Date.now()};
        paintGen();
        const res = await runJob(job);
        generation = res;
      } catch (err) {
        generation = {status: 'failed', error: {message: err.message, retry: !(err.body?.code === 'ai_not_configured'), problems: err.body?.problems}};
        if (err.body?.code === 'ai_not_configured') paintAiNote({configured: false});
      } finally {
        busy = false;
      }
      if (generation.status === 'done') applyResult(generation, {force: true});
      paintGen();
      aiStatus(true);
    }

    /* The run goes straight to the CMS server (it can take a minute, more
       than Netlify's proxy allows). If the connection drops, the result is
       still stored there: ask for it until it is ready. */
    async function runJob(job) {
      try {
        const r = await fetch(`${job.base}/api/news/generations/${job.generation.id}/run`, {method: 'POST', headers: {Authorization: `Bearer ${job.token}`}, credentials: 'omit'});
        const data = await r.json().catch(() => ({}));
        if (r.ok && data.generation) return data.generation;
        if (r.status !== 409 && r.status < 500) throw new ApiError(r.status, data);
      } catch (err) {
        if (err instanceof ApiError) throw err;
      }
      const until = Date.now() + 9 * 60 * 1000;
      while (Date.now() < until) {
        await new Promise(r => setTimeout(r, 5000));
        const {generation: g} = await api(`/api/news/generations?article=${encodeURIComponent(key)}`).catch(() => ({}));
        if (g && g.id === job.generation.id && g.status !== 'running' && g.status !== 'queued') return g;
      }
      throw new Error('No answer from the AI yet. Your material is saved; reopen this article in a few minutes, or try again.');
    }

    function applyResult(g, {force = false} = {}) {
      const k = key;
      const a = k && get(k);
      if (!a || !g?.result) return;
      if (!force && (a.title || a.summary || a.body)) return;
      // Only text worth putting back is kept (not an empty new article).
      previous = a.title || a.summary || a.body ? {title: a.title, summary: a.summary, body: a.body, slug: a.slug} : null;
      const next = clone(a);
      next.title = g.result.title;
      next.summary = g.result.summary;
      next.body = g.result.body;
      // The address follows the title until the article is on the website.
      if (a.status !== 'live' && (!a.slug || a.slug === slugify(a.title))) next.slug = uniqueSlug(slugify(next.title), articles(), k);
      if (!next.date) next.date = todayIso();
      setArticle(k, next, {structural: true});
      g.applied = true;
      toast('Draft ready. Read it through, check the points listed, then edit as you like.', {kind: 'ok', timeout: 7000});
    }

    let tick;
    function paintGen() {
      clearInterval(tick);
      const a = key ? get(key) : null;
      const s = a?.source || source();
      const hasVideo = Boolean(s.video?.src);
      const hasCaption = Boolean((s.caption || '').trim());
      const linkOk = isInstagramPost(s.url || '');
      const missing = [!linkOk && 'the link', !hasVideo && !hasCaption && 'the video or the caption'].filter(Boolean);
      const uses = hasVideo && hasCaption ? 'the whole video (its sound, what is shown and the text on screen, one frame per second) and the caption'
        : hasVideo ? 'the whole video (its sound, what is shown and the text on screen, one frame per second); there is no caption'
          : hasCaption ? 'the caption only; there is no video' : null;
      const btn = h('button', {type: 'button', class: 'btn btn--primary btn--tall', disabled: busy || Boolean(missing.length), onclick: generate}, busy ? 'Generating…' : 'Generate Draft');
      const parts = [
        h('h2', {class: 'news-step', id: 'news-step-2'}, h('span', {class: 'news-step-n', text: '2'}), 'Generate a draft'),
        h('p', {class: 'small', text: missing.length ? `Add ${missing.join(' and ')} to generate a draft.` : `The AI will use ${uses}. It does not open the Instagram link, and it is told not to add facts, names, dates or quotes that are not in this material.`}),
        h('div', {class: 'news-gen-row'}, btn,
          h('button', {type: 'button', class: 'btn', disabled: busy, onclick: () => { if (ensure()) document.getElementById('news-title')?.focus(); }}, 'Write it myself')),
      ];
      if (busy) {
        const elapsed = h('span', {class: 'muted small'});
        const started = generation?.startedHere || Date.now();
        const upd = () => {
          if (!genCard.isConnected) { clearInterval(tick); return; }
          elapsed.textContent = `${Math.round((Date.now() - started) / 1000)} s`;
        };
        upd();
        tick = setInterval(upd, 1000);
        parts.push(h('div', {class: 'progress progress--indeterminate', role: 'progressbar', 'aria-label': 'Generating'}, h('span')),
          h('p', {class: 'small'}, `The AI is ${hasVideo ? 'watching the video and ' : ''}writing a suggestion. This usually takes 20 seconds to a minute. `, elapsed));
      } else if (generation?.status === 'failed') {
        const e = generation.error || {};
        parts.push(h('div', {class: 'callout callout--error', role: 'alert'},
          h('strong', {text: 'No draft this time. '}), e.message || 'Something went wrong.',
          e.problems?.length ? null : h('span', {text: ' Your link, video and caption are saved.'}),
          e.retry !== false ? h('div', {}, h('button', {type: 'button', class: 'btn btn--sm', disabled: Boolean(missing.length), onclick: generate}, 'Try again')) : null));
      } else if (generation?.status === 'done' && generation.result) {
        const r = generation.result;
        const m = r.material || {};
        const used = [
          generation.material?.video ? `the whole video${r.seconds ? ` (${fmtTime(r.seconds)})` : ''} at one frame per second, with its sound` : null,
          generation.material?.caption ? 'the caption' : null,
        ].filter(Boolean).join(' and ');
        const isApplied = a && a.title === r.title && a.body === r.body;
        parts.push(h('div', {class: 'ai-result'},
          h('p', {class: 'small'}, h('strong', {text: `Suggested ${relTime(generation.finishedAt || generation.createdAt)}. `}), `The AI used ${used || 'the material above'}.`),
          generation.material?.video ? h('dl', {class: 'ai-found'},
            h('dt', {text: 'Speech'}), h('dd', {text: m.speech || 'None'}),
            h('dt', {text: 'Text on screen'}), h('dd', {text: m.onScreenText || 'None'}),
            h('dt', {text: 'What is shown'}), h('dd', {text: m.visuals || 'None'})) : null,
          r.checks?.length ? h('div', {class: 'callout callout--warn'}, h('strong', {text: 'Check before publishing'}),
            h('ul', {class: 'ai-checks'}, r.checks.map(c => h('li', {text: c})))) : null,
          h('p', {class: 'muted small', text: 'Text on screen that is small or shown for under a second can be missed. The AI can be wrong: compare names, numbers and quotes with the post.'}),
          h('div', {class: 'news-gen-row'},
            !isApplied ? h('button', {type: 'button', class: 'btn btn--sm', onclick: async () => {
              if ((a.title || a.summary || a.body) && !(await confirmDialog({title: 'Use this suggestion?', message: 'It replaces the current title, summary and text of this article.', confirm: 'Use suggestion'}))) return;
              applyResult(generation, {force: true});
              paintGen();
            }}, 'Use this suggestion') : null,
            previous ? h('button', {type: 'button', class: 'btn btn--sm btn--ghost', onclick: () => {
              const cur = clone(get(key));
              Object.assign(cur, previous);
              previous = null;
              setArticle(key, cur, {structural: true});
              paintGen();
              toast('Your previous text is back.');
            }}, 'Put back my text') : null)));
      }
      genCard.replaceChildren(...parts.filter(Boolean));
    }

    /* ---- 3 · the article, 4 · publishing ---- */
    function renderArticle() {
      const a = key ? get(key) : null;
      if (!a) {
        articleCard.replaceChildren(h('h2', {class: 'news-step', id: 'news-step-3'}, h('span', {class: 'news-step-n', text: '3'}), 'The article'),
          h('p', {class: 'muted', text: 'The title and text appear here after “Generate Draft”, or press “Write it myself”.'}));
        publishCard.replaceChildren();
        return;
      }
      const p = pathOf(key);
      const node = listNode().item;
      // The address follows the title while it was derived from it and the
      // article is not on the website (a live address never changes by itself).
      const fieldStore = {
        ...store,
        set(doc, path, value, opts) {
          if (path === `${p}.title`) {
            const cur = get(key);
            if (cur.status !== 'live' && (!cur.slug || cur.slug === slugify(cur.title))) {
              const slug = uniqueSlug(slugify(value), articles(), key);
              store.set(doc, `${p}.slug`, slug);
              const input = articleCard.querySelector(`[data-path="news:${p}.slug"] input`);
              if (input && document.activeElement !== input) input.value = slug;
              paintAddress();
            }
          }
          if (path === `${p}.slug`) queueMicrotask(paintAddress);
          store.set(doc, path, value, opts);
        },
      };
      const field = k => renderNode({doc: 'news', path: `${p}.${k}`, node: node[k], store: fieldStore});
      const title = field('title');
      title.querySelector('input')?.setAttribute('id', 'news-title');
      title.querySelector('label')?.setAttribute('for', 'news-title');
      const body = field('body');
      const bodyInput = body.querySelector('textarea');
      if (bodyInput) bodyInput.rows = 16;
      const address = h('p', {class: 'field-hint news-address'});
      const paintAddress = () => {
        const cur = get(key);
        address.textContent = cur?.slug ? `aringleb.com${articlePath(cur)}` : 'Fills in from the title.';
      };
      paintAddress();
      const slug = field('slug');
      slug.append(address);
      articleCard.replaceChildren(
        h('h2', {class: 'news-step', id: 'news-step-3'}, h('span', {class: 'news-step-n', text: '3'}), 'The article'),
        title, field('summary'), body,
        h('div', {class: 'news-pair'}, slug, field('date')),
        field('cover'));

      const live = a.status === 'live';
      const preview = h('a', {class: 'btn', href: `/admin/preview.html#article/${key}`, target: '_blank', rel: 'noopener'}, icon('external'), 'Preview the article');
      publishCard.replaceChildren(
        h('h2', {class: 'news-step', id: 'news-step-4'}, h('span', {class: 'news-step-n', text: '4'}), 'Publish'),
        field('status'),
        h('p', {class: live ? 'callout' : 'muted small', text: live
          ? 'This article goes on the website at the next “Publish” (top right), with any other changes not yet published. Until then the website is unchanged.'
          : 'Drafts never appear on the website. When the article is ready, set it to “On the website”, then press “Publish” at the top right.'}),
        h('div', {class: 'news-gen-row'}, preview,
          h('button', {type: 'button', class: 'btn btn--danger btn--sm', onclick: async () => {
            if (!(await confirmDialog({title: 'Delete this article?', message: live ? 'It disappears from the website at the next publish. You can restore it under History.' : 'You can restore it under History.', confirm: 'Delete', danger: true}))) return;
            const list = clone(articles());
            list.splice(indexOf(key), 1);
            store.set('news', 'articles', list);
            toast('Article deleted.');
            location.hash = '#/news';
          }}, icon('trash'), 'Delete article')));
    }

    view.rerenderScreen = () => { renderArticle(); paintGen(); };
    renderArticle();
    paintGen();
    aiStatus().then(paintAiNote);

    // Reopened: pick up the latest suggestion (also one that finished after
    // the tab was closed) and a run still going on.
    if (key) {
      api(`/api/news/generations?article=${encodeURIComponent(key)}`).then(async ({generation: g}) => {
        if (!g || busy) return;
        generation = g;
        if (g.status === 'running' || g.status === 'queued') {
          busy = true;
          generation.startedHere = Date.parse(g.createdAt);
          paintGen();
          const until = Date.now() + 9 * 60 * 1000;
          while (busy && Date.now() < until && box.isConnected) {
            await new Promise(r => setTimeout(r, 5000));
            const res = await api(`/api/news/generations?article=${encodeURIComponent(key)}`).catch(() => null);
            if (res?.generation && !['running', 'queued'].includes(res.generation.status)) { generation = res.generation; break; }
          }
          busy = false;
        }
        if (generation.status === 'done') applyResult(generation);
        paintGen();
      }).catch(() => {});
    }
    updateStatus();
  }

  return {articlesScreen, articleScreen, aiStatus};
}
