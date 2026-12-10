/* Media: browser-side resizing, upload, the picker dialog and the library.

   Photos are resized here, in the editor's own browser, to the widths the
   site uses, and encoded as WebP (JPEG where a browser cannot write WebP).
   That keeps the site fast without any paid image service. The original is
   uploaded too and kept privately, so a better version can be produced later. */

import {api, putBinary, ApiError} from './api.js';
import {h, icon, dialog, toast, confirmDialog, formatBytes} from './ui.js';
import {sniff} from '../../shared/image-meta.mjs';

export const ACCEPT_IMAGE = 'image/jpeg,image/png,image/webp';
export const ACCEPT_VIDEO = 'video/mp4';
const LADDER = [420, 640, 800, 1200, 1600, 2200];
const MAX_WIDTH = 2200;
const MAX_IMAGE = 30 * 1024 * 1024;
const MAX_VIDEO = 80 * 1024 * 1024;

let legacyCache = null;
export async function legacyImages() {
  if (!legacyCache) legacyCache = fetch('/admin/legacy-media.json').then(r => (r.ok ? r.json() : [])).catch(() => []);
  return legacyCache;
}

function canvasBlob(canvas, type, quality) {
  return new Promise(res => canvas.toBlob(res, type, quality));
}

export async function processImage(file) {
  if (!ACCEPT_IMAGE.split(',').includes(file.type)) {
    if (/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name)) throw new Error('iPhone HEIC photos are not supported by browsers. Please export it as JPG (in Photos: Share → Options → Most Compatible) and try again.');
    throw new Error('Please choose a JPG, PNG or WebP photo.');
  }
  if (file.size > MAX_IMAGE) throw new Error(`This photo is ${formatBytes(file.size)}. Please use one under 30 MB.`);
  // Decode straight at the largest size the site uses. A 45-megapixel camera
  // file decoded at full size needs ~180 MB of memory, which fails on phones
  // and busy machines; at 2200 px it needs ~30 MB. The header gives the size
  // without decoding; the shorter side is the bound because EXIF rotation can
  // swap width and height, and we never upscale.
  const head = sniff(new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer()));
  const bound = head?.width && head?.height ? Math.min(MAX_WIDTH, head.width, head.height) : null;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, bound && Math.max(head.width, head.height) > MAX_WIDTH
      ? {imageOrientation: 'from-image', resizeWidth: bound, resizeQuality: 'high'}
      : {imageOrientation: 'from-image'});
  } catch {
    throw new Error('This photo could not be opened. It may be damaged or too large for this device; please export a smaller JPG and try again.');
  }
  const {width, height} = bitmap;
  if (width < 200) throw new Error(`This photo is only ${width} pixels wide. Please use a larger one.`);
  const widths = [...new Set([...LADDER.filter(w => w < width), Math.min(width, MAX_WIDTH)])].sort((a, b) => a - b).slice(-6);
  const variants = [];
  let type = 'image/webp';
  for (const w of widths) {
    const hgt = Math.round((height * w) / width);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = hgt;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, hgt);
    let blob = await canvasBlob(canvas, type, 0.82);
    if (!blob || blob.type !== type) {
      type = 'image/jpeg';
      blob = await canvasBlob(canvas, type, 0.85);
    }
    variants.push({blob, width: w, height: hgt});
  }
  bitmap.close?.();
  return {width, height, variants};
}

const sha256Hex = async blob => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join('');

/* Staged upload (see worker/src/media.mjs): declare → send each part
   straight to the CMS server with a short-lived token → commit. The browser
   computes the SHA-256 of every part; storage verifies it on arrival. */
async function stagedUpload({kind, file, original, variants = [], alt = '', onProgress}) {
  const begin = await api('/api/media/uploads', {method: 'POST', body: {
    kind, filename: file.name, alt,
    original: {size: original.size, type: original.type, sha256: await sha256Hex(original)},
    variants: await Promise.all(variants.map(async v => ({width: v.width, height: v.height, size: v.blob.size, type: v.blob.type, sha256: await sha256Hex(v.blob)}))),
  }});
  if (begin.duplicate) return begin.asset;
  const parts = [{name: 'original', blob: original}, ...variants.map(v => ({name: `w${v.width}`, blob: v.blob}))];
  const total = parts.reduce((n, p) => n + p.blob.size, 0);
  let done = 0;
  for (const p of parts) {
    await putBinary(`${begin.uploadBase}/api/media/uploads/${begin.id}/${p.name}`, p.blob, begin.token, f => onProgress?.((done + f * p.blob.size) / total));
    done += p.blob.size;
  }
  const res = await api(`/api/media/uploads/${begin.id}/commit`, {method: 'POST', body: {}});
  return res.asset;
}

export async function uploadImage(file, {alt = '', onProgress} = {}) {
  const processed = await processImage(file);
  return stagedUpload({kind: 'image', file, original: file, variants: processed.variants, alt, onProgress});
}

export async function uploadVideo(file, {onProgress} = {}) {
  if (file.type !== 'video/mp4' && !/\.mp4$/i.test(file.name)) throw new Error('Please choose an MP4 video.');
  if (file.size > MAX_VIDEO) throw new Error(`This video is ${formatBytes(file.size)}. Videos can be up to 80 MB; please export a smaller MP4.`);
  const original = file.type === 'video/mp4' ? file : new Blob([file], {type: 'video/mp4'});
  return stagedUpload({kind: 'video', file, original, onProgress});
}

/* Library entries → the value stored in a content field. */
export function assetToImageValue(asset, alt) {
  const vs = asset.variants.filter(v => v.width);
  const main = vs.find(v => v.width >= 1200) || vs.at(-1);
  const largest = vs.at(-1);
  return {
    src: main.url,
    alt: alt ?? asset.alt ?? '',
    width: largest.width,
    height: largest.height,
    srcset: vs.map(v => [v.url, v.width]),
    asset: asset.id,
  };
}

export function legacyToImageValue(entry, alt) {
  const out = {src: entry.src, alt: alt ?? '', width: entry.width, height: entry.height};
  if (entry.srcset?.length > 1) out.srcset = entry.srcset;
  if (entry.avif?.length) out.avif = entry.avif;
  return out;
}

export function thumbOf(value) {
  if (!value?.src) return null;
  const small = value.srcset?.[0]?.[0];
  return small || value.src;
}

/* ---------------- picker ---------------- */

export function dropZone({accept, label, onFiles}) {
  const input = h('input', {type: 'file', accept, class: 'sr-only', onchange: () => input.files.length && onFiles([...input.files])});
  const zone = h('label', {class: 'drop'}, input, icon(accept.includes('video') ? 'photo' : 'image'),
    h('strong', {text: label}), h('span', {text: 'or drag a file here'}));
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('is-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('is-over'));
  zone.addEventListener('drop', e => {
    e.preventDefault();
    zone.classList.remove('is-over');
    if (e.dataTransfer.files.length) onFiles([...e.dataTransfer.files]);
  });
  return zone;
}

export function progressBar() {
  const bar = h('div', {class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0'}, h('span'));
  bar.set = (f, label) => {
    bar.firstChild.style.width = `${Math.round(f * 100)}%`;
    bar.setAttribute('aria-valuenow', String(Math.round(f * 100)));
    if (label) bar.setAttribute('aria-label', label);
  };
  return bar;
}

/* Resolves with the new field value, `null` for "remove", or undefined when
   cancelled. */
export function pickImage({field, current}) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    const altInput = h('textarea', {class: 'input', rows: 2, maxlength: 300, id: 'pick-alt'});
    altInput.value = current?.alt || '';
    const status = h('p', {class: 'pick-status', 'aria-live': 'polite'});
    const bar = progressBar();
    bar.hidden = true;
    const grid = h('div', {class: 'pick-grid', role: 'listbox', 'aria-label': 'Images in the library'});
    let selected = null;

    const select = (value, card) => {
      selected = value;
      for (const c of grid.querySelectorAll('[aria-selected="true"]')) c.setAttribute('aria-selected', 'false');
      card?.setAttribute('aria-selected', 'true');
      if (!altInput.value && value.alt) altInput.value = value.alt;
      useBtn.disabled = false;
    };

    const ratioHint = field.ratio ? `Best shape: ${field.ratio > 1.05 ? 'landscape' : field.ratio < 0.95 ? 'portrait' : 'square'}${field.ratio && Math.abs(field.ratio - 1) > 0.05 ? ` (about ${ratioText(field.ratio)})` : ''}. ` : '';
    const zone = dropZone({accept: ACCEPT_IMAGE, label: 'Upload a photo from your computer', onFiles: async files => {
      const file = files[0];
      status.textContent = 'Preparing the photo…';
      bar.hidden = false;
      bar.set(0.05, 'Uploading');
      try {
        const asset = await uploadImage(file, {alt: altInput.value, onProgress: f => bar.set(0.1 + f * 0.9)});
        bar.set(1);
        status.textContent = `Uploaded ${asset.filename}.`;
        const value = assetToImageValue(asset, altInput.value || asset.alt);
        const card = card4(value, asset.filename, true);
        grid.prepend(card);
        select(value, card);
        if (field.ratio && asset.width && Math.abs(asset.width / asset.height - field.ratio) / field.ratio > 0.25) {
          status.textContent += ` Note: this spot is ${ratioText(field.ratio)}; the photo will be cropped to fit.`;
        }
        altInput.focus();
      } catch (err) {
        status.textContent = err.message;
        status.classList.add('is-error');
      } finally {
        setTimeout(() => { bar.hidden = true; }, 600);
      }
    }});

    const card4 = (value, label, fresh = false) => {
      const card = h('button', {type: 'button', class: `pick-card${fresh ? ' is-new' : ''}`, role: 'option', 'aria-selected': 'false', title: label,
        onclick: () => select(value, card)},
      h('img', {src: thumbOf(value), alt: '', loading: 'lazy'}), h('span', {text: label}));
      return card;
    };

    (async () => {
      const [{assets}, legacy] = await Promise.all([api('/api/media').catch(() => ({assets: []})), legacyImages()]);
      for (const a of assets.filter(x => x.kind === 'image')) grid.append(card4(assetToImageValue(a), a.filename || 'Uploaded image'));
      for (const l of legacy) grid.append(card4(legacyToImageValue(l), l.label));
      if (current?.src) {
        const match = [...grid.children].find(c => c.querySelector('img')?.getAttribute('src') === thumbOf(current));
        if (match) { match.setAttribute('aria-selected', 'true'); selected = current; }
      }
    })();

    const useBtn = h('button', {type: 'button', class: 'btn btn--primary', disabled: true, onclick: () => {
      if (!selected) return;
      const alt = altInput.value.trim();
      if (!alt && !field.decorative) {
        status.textContent = 'Please describe the photo in a few words first. It is read aloud to blind visitors and helps Google.';
        status.classList.add('is-error');
        altInput.focus();
        return;
      }
      finish({...selected, alt});
      d.close();
    }}, 'Use this image');

    const body = h('div', {class: 'pick'},
      h('p', {class: 'pick-hint', text: `${ratioHint}${field.hint || ''}`}),
      zone, bar, status,
      h('label', {class: 'field-label', for: 'pick-alt'}, field.decorative ? 'Description (optional — this image is decorative)' : 'Describe the photo (alt text)'),
      altInput,
      h('p', {class: 'field-hint', text: 'For example: “Alexander Ringleb behind the bar at Burgermeister”.'}),
      h('h3', {class: 'pick-sub', text: 'Or choose one already on the site'}),
      grid);
    const actions = [{label: 'Cancel'}];
    if (current?.src && field.optional) actions.push({label: 'Remove image', danger: true, onClick: () => { finish(null); }});
    const d = dialog({title: `${field.label}`, body, wide: true, actions, onClose: () => finish(undefined)});
    d.foot.append(useBtn);
    useBtn.disabled = !current?.src;
    if (current?.src) selected = current;
  });
}

function ratioText(r) {
  const known = [[1, '1:1'], [4 / 5, '4:5'], [2 / 3, '2:3'], [3 / 4, '3:4'], [9 / 16, '9:16'], [3 / 2, '3:2'], [4 / 3, '4:3'], [16 / 9, '16:9'], [1.91, '1.91:1']];
  return known.reduce((best, k) => (Math.abs(k[0] - r) < Math.abs(best[0] - r) ? k : best))[1];
}

export function pickVideo({field, current}) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    const status = h('p', {class: 'pick-status', 'aria-live': 'polite'});
    const bar = progressBar();
    bar.hidden = true;
    const zone = dropZone({accept: ACCEPT_VIDEO, label: 'Upload an MP4 video', onFiles: async files => {
      bar.hidden = false;
      status.textContent = 'Uploading…';
      try {
        const asset = await uploadVideo(files[0], {onProgress: f => bar.set(f)});
        finish({src: asset.variants[0].url, asset: asset.id});
        d.close();
        toast('Video uploaded.');
      } catch (err) {
        status.textContent = err.message;
        status.classList.add('is-error');
      }
    }});
    const actions = [{label: 'Cancel'}];
    if (current?.src && field.optional) actions.push({label: 'Remove video', danger: true, onClick: () => finish(null)});
    const d = dialog({
      title: field.label,
      body: h('div', {class: 'pick'},
        current?.src ? h('video', {src: current.src, muted: true, controls: true, class: 'pick-video', preload: 'metadata'}) : null,
        h('p', {class: 'pick-hint', text: 'Vertical MP4, up to 80 MB. It plays muted on the page; the cover image shows until it starts.'}),
        zone, bar, status),
      actions,
      onClose: () => finish(undefined),
    });
  });
}

/* ---------------- library screen ---------------- */

export async function renderLibrary(root) {
  root.replaceChildren(h('div', {class: 'screen-head'},
    h('div', {}, h('h1', {text: 'Media library'}), h('p', {class: 'muted', text: 'Every photo and video the site can use. Files still used on the site, or by a version you can restore, cannot be deleted.'}))));
  const status = h('p', {class: 'pick-status', 'aria-live': 'polite'});
  const bar = progressBar();
  bar.hidden = true;
  const grid = h('div', {class: 'lib-grid'});
  const zone = dropZone({accept: `${ACCEPT_IMAGE},${ACCEPT_VIDEO}`, label: 'Upload photos or videos', onFiles: async files => {
    for (const file of files) {
      bar.hidden = false;
      status.classList.remove('is-error');
      status.textContent = `Uploading ${file.name}…`;
      try {
        if (file.type.startsWith('video/')) await uploadVideo(file, {onProgress: f => bar.set(f)});
        else await uploadImage(file, {onProgress: f => bar.set(f)});
        status.textContent = `${file.name} uploaded.`;
      } catch (err) {
        status.textContent = `${file.name}: ${err.message}`;
        status.classList.add('is-error');
      }
    }
    bar.hidden = true;
    load();
  }});
  root.append(zone, bar, status, h('h2', {class: 'lib-sub', text: 'Uploaded'}), grid);
  const legacyGrid = h('div', {class: 'lib-grid'});
  root.append(h('h2', {class: 'lib-sub', text: 'Built into the site'}),
    h('p', {class: 'muted', text: 'The original photographs of the site. They can be reused anywhere and are never deleted.'}), legacyGrid);

  async function load() {
    const {assets} = await api('/api/media');
    grid.replaceChildren(...(assets.length ? assets.map(card) : [h('p', {class: 'muted', text: 'Nothing uploaded yet.'})]));
  }
  function card(a) {
    const alt = h('input', {class: 'input input--sm', value: a.alt, maxlength: 300, 'aria-label': `Description of ${a.filename}`, placeholder: 'Describe the photo'});
    alt.addEventListener('change', async () => {
      try { await api(`/api/media/${a.id}`, {method: 'PATCH', body: {alt: alt.value}}); toast('Description saved.'); } catch (e) { toast(e.message, {kind: 'error'}); }
    });
    const used = a.usedIn.length;
    const del = h('button', {type: 'button', class: 'btn btn--sm btn--danger', disabled: used > 0, title: used ? 'Still in use' : 'Delete this file',
      onclick: async () => {
        if (!(await confirmDialog({title: 'Delete this file?', message: `${a.filename} will be removed for good.`, confirm: 'Delete', danger: true}))) return;
        try { await api(`/api/media/${a.id}`, {method: 'DELETE'}); toast('Deleted.'); load(); } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not delete.', {kind: 'error'}); }
      }}, icon('trash'), 'Delete');
    const media = a.kind === 'video'
      ? h('video', {src: a.variants[0].url, muted: true, preload: 'metadata'})
      : h('img', {src: a.variants[0].url, alt: '', loading: 'lazy'});
    return h('figure', {class: 'lib-card'}, media,
      h('figcaption', {},
        h('strong', {text: a.filename || 'File'}),
        h('span', {class: 'muted', text: `${a.width ? `${a.width}×${a.height} · ` : ''}${formatBytes(a.bytes)} · ${used ? `used in ${describeUse(a.usedIn)}` : 'not used'}`}),
        a.kind === 'image' ? alt : null, del));
  }
  load().catch(e => { status.textContent = e.message; status.classList.add('is-error'); });
  for (const l of await legacyImages()) {
    legacyGrid.append(h('figure', {class: 'lib-card lib-card--fixed'}, h('img', {src: thumbOf(legacyToImageValue(l)), alt: '', loading: 'lazy'}),
      h('figcaption', {}, h('strong', {text: l.label}), h('span', {class: 'muted', text: `${l.width}×${l.height}`}))));
  }
}

function describeUse(list) {
  const drafts = list.filter(x => x.startsWith('draft:')).map(x => x.slice(6));
  const rest = list.length - drafts.length;
  return [drafts.length ? drafts.join(', ') : null, rest ? `${rest} saved version${rest === 1 ? '' : 's'}` : null].filter(Boolean).join(' + ');
}
