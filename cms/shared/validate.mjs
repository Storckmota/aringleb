/* Validation and normalisation of content documents against SCHEMA.

   validateDoc(docId, data, {mode}) returns {value, errors}. `value` is a
   clean copy: unknown keys are dropped, strings have control characters
   removed, and nothing that is not in the schema survives. Errors carry the
   dotted path and a sentence the editor can show as is.

   mode 'draft'   type and size checks only; empty fields are allowed, so
                  half-finished work can always be saved.
   mode 'publish' additionally requires every non-optional field, list
                  minimums and alt text on non-decorative images. A list
                  with `liveWhen` (News) applies this only to items marked
                  "live": a draft article never blocks publishing the site. */

import {SCHEMA} from './schema.mjs';
import {safeUrl} from './render.mjs';
import {SLUG, isInstagramPost, isIsoDate} from './news.mjs';

export const MEDIA_PATH = /^\/media\/[a-f0-9]{16,64}(?:-w\d{2,4})?\.(?:webp|jpg|png|avif|mp4)$/;
export const LEGACY_IMAGE_PATH = /^\/assets\/img\/[A-Za-z0-9_.-]+\.(?:webp|avif|jpg|jpeg|png)$/;
export const LEGACY_VIDEO_PATH = /^\/assets\/video\/[A-Za-z0-9_.-]+\.mp4$/;
const KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
const EMAIL = /^[^\s@<>()"',;:]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

// One scan finds whether any cleaning is needed; clean text (nearly all of
// it) is then returned as is. Long News articles make this the hot path of
// an autosave (Workers Free: 10 ms of CPU).
const DIRTY = /[\u0000-\u0009\u000b-\u001f\u007f‪-‮⁦-⁩]/;
const DIRTY_ONE_LINE = /[\u0000-\u001f\u007f‪-‮⁦-⁩]/;

function cleanString(s, {multiline = false} = {}) {
  // Keep tabs out, newlines only where allowed; drop other control and
  // bidi-override characters that could disguise text.
  let out = String(s);
  if (!(multiline ? DIRTY : DIRTY_ONE_LINE).test(out)) return out;
  out = out.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g, '').replace(/\t/g, ' ');
  if (!multiline) out = out.replace(/\n+/g, ' ');
  return out;
}

export function urlKind(u) {
  if (u.startsWith('/') || u.startsWith('#')) return 'internal';
  if (u.startsWith('mailto:')) return 'mailto';
  if (u.startsWith('tel:')) return 'tel';
  return 'external';
}

function imageSrcOk(src) {
  return MEDIA_PATH.test(src) || LEGACY_IMAGE_PATH.test(src);
}

export function validateDoc(docId, data, {mode = 'draft'} = {}) {
  const schema = SCHEMA[docId];
  if (!schema) return {value: null, errors: [{path: '', message: `Unknown document "${docId}".`}]};
  const errors = [];
  const err = (path, message) => errors.push({path, message});

  // `strict` is per branch: a News draft inside a publish check is checked
  // like a draft.
  function check(node, value, path, siblings, strict = mode === 'publish') {
    const label = node.label || path;
    // A conditional field is only required when its sibling says so.
    let required = !node.optional;
    if (node.when) {
      const neg = node.when.startsWith('!');
      const other = siblings?.[neg ? node.when.slice(1) : node.when];
      const filled = Boolean(other && (typeof other !== 'object' || other.src));
      required = neg ? !filled : filled;
    }
    switch (node.type) {
      case 'note':
        return undefined;
      case 'group': {
        const src = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
        if (value != null && src !== value) err(path, `${label} has the wrong shape.`);
        const out = {};
        for (const [k, child] of Object.entries(node.fields)) {
          const v = check(child, src[k], path ? `${path}.${k}` : k, src, strict);
          if (v !== undefined) out[k] = v;
        }
        return out;
      }
      case 'list': {
        let arr = Array.isArray(value) ? value : [];
        if (value != null && !Array.isArray(value)) err(path, `${label} has the wrong shape.`);
        if (arr.length > node.max) err(path, `${label} can have at most ${node.max} items.`);
        if (strict && arr.length < node.min) err(path, `${label} needs at least ${node.min} item${node.min === 1 ? '' : 's'}.`);
        arr = arr.slice(0, node.max);
        const seen = new Set();
        return arr.map((item, i) => {
          const p = `${path}.${i}`;
          const src = item && typeof item === 'object' && !Array.isArray(item) ? item : {};
          let key = typeof src._key === 'string' && KEY.test(src._key) ? src._key : null;
          if (!key || seen.has(key)) {
            if (src._key !== undefined) err(p, `${node.itemLabel} ${i + 1} has an invalid or duplicate key.`);
            key = `item-${i + 1}`;
            while (seen.has(key)) key += 'x';
          }
          seen.add(key);
          const out = {_key: key};
          const itemStrict = node.liveWhen ? strict && src[node.liveWhen] === 'live' : strict;
          for (const [k, child] of Object.entries(node.item)) {
            const v = check(child, src[k], `${p}.${k}`, src, itemStrict);
            if (v !== undefined) out[k] = v;
          }
          return out;
        });
      }
      case 'text': {
        if (value != null && typeof value !== 'string') err(path, `${label} must be text.`);
        const v = cleanString(typeof value === 'string' ? value : '', {multiline: node.multiline});
        if (v.length > node.max) err(path, `${label} is too long (${v.length} of ${node.max} characters).`);
        if (strict && required && !v.trim()) err(path, `${label} is empty.`);
        if (v && node.format === 'email' && !EMAIL.test(v)) err(path, `${label} is not a valid email address.`);
        if (v && node.format === 'slug' && !SLUG.test(v)) err(path, `${label} can only use lowercase letters, numbers and single hyphens, e.g. miami-marine-stadium.`);
        if (v && node.format === 'date' && !isIsoDate(v)) err(path, `${label} must be a date like 2026-12-09.`);
        return v.slice(0, node.max);
      }
      case 'rich': {
        if (value != null && !Array.isArray(value)) err(path, `${label} has the wrong shape.`);
        const spans = [];
        let total = 0;
        for (const span of Array.isArray(value) ? value : []) {
          if (!span || typeof span.text !== 'string') { err(path, `${label} contains an invalid piece of text.`); continue; }
          let t = cleanString(span.text, {multiline: true});
          if (!node.breaks) t = t.replace(/\n+/g, ' ');
          const marks = Array.isArray(span.marks) ? [...new Set(span.marks)].filter(m => node.marks.includes(m)).sort() : [];
          if (Array.isArray(span.marks) && span.marks.some(m => !node.marks.includes(m))) err(path, `${label} uses formatting that is not allowed here.`);
          if (!t) continue;
          total += t.length;
          const last = spans[spans.length - 1];
          if (last && (last.marks || []).join() === marks.join()) last.text += t;
          else spans.push(marks.length ? {text: t, marks} : {text: t});
        }
        if (total > node.max) err(path, `${label} is too long (${total} of ${node.max} characters).`);
        if (strict && required && !spans.some(s => s.text.trim())) err(path, `${label} is empty.`);
        return spans;
      }
      case 'url': {
        if (value != null && typeof value !== 'string') err(path, `${label} must be a link.`);
        const raw = typeof value === 'string' ? value.trim() : '';
        if (!raw) {
          if (strict && required) err(path, `${label} is empty.`);
          return '';
        }
        const v = safeUrl(raw);
        if (!v) { err(path, `${label} is not a valid link. Use a full address starting with https://, or a page of this site starting with /.`); return ''; }
        if (node.kinds && !node.kinds.includes(urlKind(v))) err(path, `${label} must be ${node.kinds.includes('external') ? 'a full web address starting with https://' : 'a link of another kind'}.`);
        if (urlKind(v) === 'external' && !/^https?:\/\//.test(v)) err(path, `${label} must start with https://.`);
        if (node.format === 'instagram' && !isInstagramPost(v)) err(path, `${label} must be the link of an Instagram post, like https://www.instagram.com/reel/…/ or …/p/…/.`);
        return v;
      }
      case 'image': {
        if (value == null || value === '') {
          if (strict && required) err(path, `${label} is missing.`);
          return node.optional ? null : {src: '', alt: ''};
        }
        if (typeof value !== 'object' || Array.isArray(value)) { err(path, `${label} has the wrong shape.`); return null; }
        const out = {src: typeof value.src === 'string' ? value.src : ''};
        if (!out.src) {
          if (strict && required) err(path, `${label} is missing.`);
        } else if (!imageSrcOk(out.src)) err(path, `${label} must come from the media library.`);
        const alt = cleanString(typeof value.alt === 'string' ? value.alt : '');
        if (alt.length > 300) err(path, `The description of ${label} is too long.`);
        out.alt = alt.slice(0, 300);
        if (strict && out.src && !node.decorative && !out.alt.trim()) err(path, `${label} needs a short description (alt text) for screen readers and Google.`);
        for (const k of ['width', 'height']) {
          if (value[k] == null) continue;
          if (!Number.isInteger(value[k]) || value[k] < 1 || value[k] > 10000) err(path, `${label} has an invalid size.`);
          else out[k] = value[k];
        }
        for (const k of ['srcset', 'avif']) {
          if (value[k] == null) continue;
          const ok = Array.isArray(value[k]) && value[k].length <= 8 && value[k].every(e => Array.isArray(e) && e.length === 2 && typeof e[0] === 'string' && imageSrcOk(e[0]) && Number.isInteger(e[1]) && e[1] > 0 && e[1] <= 10000);
          if (!ok) err(path, `${label} has an invalid set of sizes.`);
          else out[k] = value[k].map(([u, w]) => [u, w]);
        }
        if (value.asset != null) {
          if (typeof value.asset === 'string' && /^[a-f0-9]{16,64}$/.test(value.asset)) out.asset = value.asset;
          else err(path, `${label} references an unknown file.`);
        }
        return out;
      }
      case 'video': {
        if (value == null || value === '' || (typeof value === 'object' && !value.src)) {
          if (strict && required) err(path, `${label} is missing.`);
          return null;
        }
        const src = typeof value === 'object' ? value.src : null;
        if (typeof src !== 'string' || !(MEDIA_PATH.test(src) || LEGACY_VIDEO_PATH.test(src)) || !src.endsWith('.mp4')) {
          err(path, `${label} must be an MP4 from the media library.`);
          return null;
        }
        const out = {src};
        if (typeof value.asset === 'string' && /^[a-f0-9]{16,64}$/.test(value.asset)) out.asset = value.asset;
        return out;
      }
      case 'toggle':
        if (value != null && typeof value !== 'boolean') err(path, `${label} must be on or off.`);
        return value === true;
      case 'select': {
        const allowed = node.options.map(o => o.value);
        const v = value == null ? allowed[0] : value;
        if (!allowed.includes(v)) { err(path, `${label} has an unknown option.`); return allowed[0]; }
        return v;
      }
      case 'trackingId': {
        if (value != null && typeof value !== 'string') err(path, `${label} must be text.`);
        const v = typeof value === 'string' ? value.trim().toUpperCase() : '';
        if (v && !new RegExp(node.pattern).test(v)) err(path, `${label} does not look right. It should look like ${node.example}.`);
        return v && new RegExp(node.pattern).test(v) ? v : '';
      }
      default:
        err(path, `Unknown field type ${node.type}.`);
        return undefined;
    }
  }

  const value = check(schema, data, '');
  const strict = mode === 'publish';

  if (docId === 'tracking') {
    for (const k of ['gtm', 'ga4', 'googleAds', 'metaPixel']) {
      if (strict && value[k]?.enabled && !value[k]?.id) err(`${k}.id`, `${SCHEMA.tracking.fields[k].label} is switched on but has no ID.`);
    }
  }
  if (docId === 'news') {
    // Two articles can never share an address. Shown on the later one while
    // editing; it blocks publishing only when one of the two is on the
    // website (two drafts may clash until one of them goes live).
    const bySlug = new Map();
    value.articles.forEach((a, i) => {
      if (!a.slug) return;
      if (!bySlug.has(a.slug)) { bySlug.set(a.slug, i); return; }
      const other = value.articles[bySlug.get(a.slug)];
      if (!strict || a.status === 'live' || other.status === 'live') err(`articles.${i}.slug`, `Another article (“${other.title || 'untitled'}”) already uses this web address.`);
    });
  }
  return {value, errors};
}

/* Image and video references inside a document, for "is this file still
   used?" checks before deletion. */
export function collectMedia(data, out = new Set()) {
  if (Array.isArray(data)) for (const v of data) collectMedia(v, out);
  else if (data && typeof data === 'object') {
    if (typeof data.src === 'string' && MEDIA_PATH.test(data.src)) out.add(data.src);
    if (typeof data.asset === 'string') out.add(`asset:${data.asset}`);
    for (const k of ['srcset', 'avif']) if (Array.isArray(data[k])) for (const [u] of data[k]) if (MEDIA_PATH.test(u)) out.add(u);
    for (const [k, v] of Object.entries(data)) if (!['srcset', 'avif'].includes(k)) collectMedia(v, out);
  }
  return out;
}
