/* The visual canvas: the real page, rendered from the draft, editable in place.

   The page template (built with the site's own CSS and JavaScript, see
   scripts/build-editor.mjs) is rendered with the draft content by the same
   renderer the public build uses, then loaded into a same-origin iframe.
   The editor works directly on that document:
     hover       a quiet outline on anything editable
     click text  edit it right there (only the formatting the field allows)
     click photo open the image picker
     list items  a small toolbar: move, duplicate, delete, add
   Text edits update the page in place. Anything that changes structure (a
   new item, another image, a switched option) re-renders the page from the
   draft, keeping the scroll position. */

import {renderDocument, readText, writeText, parseAttrSpec} from '../../shared/render.mjs';
import {PAGES} from '../../shared/schema.mjs';
import {renderListing, renderArticlePage, liveArticles} from '../../shared/news.mjs';
import {splitRef, fieldAt, getIn} from './model.js';
import {wireRich} from './forms.js';
import canvasCss from './canvas.css?raw';

const templateCache = new Map();
async function template(pageId) {
  if (!templateCache.has(pageId)) {
    templateCache.set(pageId, fetch(`${import.meta.env.BASE_URL}site/${PAGES[pageId].template}`, {credentials: 'same-origin'}).then(r => {
      if (!r.ok) throw new Error(`The ${PAGES[pageId].label} template could not be loaded.`);
      return r.text();
    }));
  }
  return templateCache.get(pageId);
}

/* `article`: an article of the News draft, shown as its own page (the Press
   page with the article as its content), as the build makes it. */
export async function pageHtml(pageId, docs, {editor = true, article = null} = {}) {
  const doc = new DOMParser().parseFromString(await template(pageId), 'text/html');
  renderDocument(doc, {page: docs[pageId], site: docs.site, docs, vars: {$tracking: false}}, {
    page: pageId, path: PAGES[pageId].path, isHome: pageId === 'home', editor,
  });
  if (pageId === 'press' && article) renderArticlePage(doc, {article, articles: liveArticles(docs.news), press: docs.press, site: docs.site, origin: location.origin});
  else if (pageId === 'press') renderListing(doc, docs.news, {editor});
  doc.documentElement.setAttribute('data-cms-editing', editor ? 'edit' : 'preview');
  return `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
}

/* Absolute reference of a binding: item-relative paths are prefixed with
   their list path and index, so "title" inside the 2nd reel becomes
   "@insights.reels.1.title". */
export function absoluteRef(el, attrValue) {
  let ref = attrValue;
  if (!ref || ref.startsWith('$')) return null;
  let node = el;
  while (!ref.startsWith('site.') && !ref.startsWith('@')) {
    const item = node?.closest?.('[data-cms-item]');
    if (!item) break;
    const list = item.parentElement?.closest('[data-cms-list]');
    if (!list) break;
    ref = `${list.getAttribute('data-cms-list')}.${item.getAttribute('data-cms-item')}.${ref}`;
    node = list.parentElement;
  }
  return ref;
}

export function createCanvas({frame, store, onSelect, onOpenImage}) {
  let pageId = null;
  let mode = 'edit';
  let editing = null;
  let doc = null;
  let toolbar = null;
  let hoverEl = null;
  let selectedEl = null;
  let pendingRestore = null;
  let allowSiteClick = false;

  async function load(id, {keepScroll = false} = {}) {
    const prev = keepScroll && doc ? {
      y: doc.defaultView.scrollY,
      openCase: doc.querySelector('.case-layer.is-open [data-case-panel]:not([hidden])')?.getAttribute('data-case-panel'),
      caseScroll: doc.querySelector('.case-layer.is-open [data-case-panel]:not([hidden])')?.scrollTop,
    } : null;
    pageId = id;
    const html = await pageHtml(id, store.docs(), {editor: true});
    pendingRestore = prev;
    frame.setAttribute('aria-busy', 'true');
    frame.srcdoc = html;
  }

  frame.addEventListener('load', () => {
    doc = frame.contentDocument;
    if (!doc?.documentElement?.hasAttribute('data-cms-editing')) return;
    frame.removeAttribute('aria-busy');
    const style = doc.createElement('style');
    style.textContent = canvasCss;
    doc.head.append(style);
    doc.documentElement.style.setProperty('--cms-scale', frame.dataset.scale || '1');
    setMode(mode);
    wire();
    if (pendingRestore) {
      const {y, openCase, caseScroll} = pendingRestore;
      const restore = () => {
        doc.defaultView.scrollTo(0, y);
        if (openCase) {
          allowSiteClick = true;
          doc.querySelector(`[data-case-open="${CSS.escape(openCase)}"]`)?.click();
          allowSiteClick = false;
          requestAnimationFrame(() => {
            const p = doc.querySelector(`[data-case-panel="${CSS.escape(openCase)}"]`);
            if (p) p.scrollTop = caseScroll || 0;
          });
        }
      };
      restore();
      // Site scripts settle layout over the first frames; restore again.
      setTimeout(restore, 120);
      pendingRestore = null;
    }
  });

  function setMode(m) {
    mode = m;
    if (!doc) return;
    doc.documentElement.setAttribute('data-cms-editing', m);
    if (m !== 'edit') { stopEditing(); hideToolbar(); clearHover(); }
  }

  const textSel = '[data-cms]:not([data-cms^="$"])';

  function bindingOf(el) {
    const ref = absoluteRef(el, el.getAttribute('data-cms'));
    if (!ref) return null;
    const {doc: d, path} = splitRef(pageId, ref);
    const node = fieldAt(d, path);
    return node && ['text', 'rich'].includes(node.type) ? {doc: d, path, node, ref} : null;
  }

  function linkOf(el) {
    const a = el.closest('[data-cms-attr*="href:{"]');
    if (!a) return null;
    const spec = parseAttrSpec(a.getAttribute('data-cms-attr')).find(([k]) => k === 'href');
    const m = spec && /^\{([^{}]+)\}$/.exec(spec[1]);
    if (!m) return null;
    const ref = absoluteRef(a, m[1]);
    const {doc: d, path} = splitRef(pageId, ref);
    return {doc: d, path, node: fieldAt(d, path)};
  }

  function imageOf(target) {
    let img = target.closest('[data-cms-img]');
    if (!img) {
      const inside = target.querySelectorAll?.('[data-cms-img]');
      if (inside?.length === 1) img = inside[0];
      else {
        const fig = target.closest('figure, picture, .press-media, .reel-media');
        const one = fig?.querySelectorAll('[data-cms-img]');
        if (one?.length === 1) img = one[0];
      }
    }
    if (!img) return null;
    const ref = absoluteRef(img, img.getAttribute('data-cms-img'));
    const {doc: d, path} = splitRef(pageId, ref);
    return {el: img, doc: d, path, node: fieldAt(d, path)};
  }

  function itemOf(el) {
    const item = el.closest('[data-cms-item]');
    if (!item) return null;
    const list = item.parentElement.closest('[data-cms-list]');
    const ref = absoluteRef(list, list.getAttribute('data-cms-list'));
    const {doc: d, path} = splitRef(pageId, ref);
    return {el: item, list, doc: d, path, index: Number(item.getAttribute('data-cms-item')), node: fieldAt(d, path)};
  }

  function wire() {
    doc.addEventListener('mouseover', e => {
      if (mode !== 'edit') return;
      const t = e.target;
      if (t.closest?.('.cms-ui')) return;
      const target = t.closest?.(textSel) || imageOf(t)?.el || t.closest?.('[data-cms-item]');
      if (target !== hoverEl) {
        clearHover();
        hoverEl = target;
        hoverEl?.classList.add('cms-hover');
      }
      const item = itemOf(t);
      if (item && !t.closest('.cms-ui')) showToolbar(item);
    });
    doc.addEventListener('mouseleave', () => clearHover());

    // Capture phase: decide before the site's own handlers see the click.
    doc.addEventListener('click', e => {
      if (allowSiteClick) return;
      const t = e.target;
      if (t.closest?.('.cms-ui')) return;
      const a = t.closest?.('a[href]');
      const caseUi = t.closest?.('[data-case-close], .case-backdrop');
      if (mode !== 'edit') {
        // Preview: everything works except leaving the page.
        if (a && !a.hasAttribute('data-case-open') && !a.getAttribute('href').startsWith('#')) e.preventDefault();
        return;
      }
      if (caseUi || t.closest?.('button.nav-toggle')) return;
      const textEl = t.closest?.(textSel);
      const binding = textEl && bindingOf(textEl);
      const img = !binding && imageOf(t);
      if (a || binding || img) { e.preventDefault(); e.stopPropagation(); }
      if (binding) startEditing(textEl, binding, e);
      else if (img) { stopEditing(); onOpenImage(img); }
      select(t, {binding, img});
    }, true);

    // Forms on the page never submit from the editor.
    doc.addEventListener('submit', e => e.preventDefault(), true);
    doc.addEventListener('scroll', () => { if (toolbar?.item) positionToolbar(toolbar.item); }, true);
    doc.defaultView.addEventListener('resize', () => { if (toolbar?.item) positionToolbar(toolbar.item); });
  }

  function select(target, {binding, img}) {
    selectedEl?.classList.remove('cms-selected');
    const item = itemOf(target);
    const link = linkOf(target);
    selectedEl = (binding ? target.closest(textSel) : img?.el) || item?.el || null;
    selectedEl?.classList.add('cms-selected');
    onSelect({
      binding: binding && {doc: binding.doc, path: binding.path},
      image: img && {doc: img.doc, path: img.path},
      link: link && {doc: link.doc, path: link.path},
      item: item && {doc: item.doc, path: item.path, index: item.index},
    });
  }

  function placeCaret(el, e) {
    const range = doc.caretRangeFromPoint?.(e.clientX, e.clientY);
    const sel = doc.getSelection();
    if (range && el.contains(range.startContainer)) {
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      sel.selectAllChildren(el);
      sel.collapseToEnd();
    }
  }

  function startEditing(el, binding, e) {
    if (editing?.el === el) return;
    stopEditing();
    const rich = binding.node.type === 'rich';
    el.setAttribute('contenteditable', rich ? 'true' : 'plaintext-only');
    if (el.getAttribute('contenteditable') !== 'plaintext-only' && !rich) el.setAttribute('contenteditable', 'true');
    for (const keep of el.querySelectorAll('[data-cms-keep]')) keep.setAttribute('contenteditable', 'false');
    el.setAttribute('spellcheck', 'true');
    el.classList.add('cms-editing');
    const onInput = () => {
      const value = readText(el, {rich});
      const max = binding.node.max;
      const len = rich ? value.reduce((n, s) => n + s.text.length, 0) : value.length;
      el.classList.toggle('cms-over', len > max);
      store.set(binding.doc, binding.path, value, {fromCanvas: true});
      // Same field shown twice (hero button, scrolling strip, …): keep in step.
      for (const twin of doc.querySelectorAll(textSel)) {
        if (twin === el) continue;
        const b = bindingOf(twin);
        if (b && b.doc === binding.doc && b.path === binding.path) writeText(twin, value, {editor: true});
      }
    };
    const node = {...binding.node, breaks: rich ? binding.node.breaks : false};
    const off = new AbortController();
    wireRichOnce(el, node, onInput, off.signal);
    el.addEventListener('blur', () => setTimeout(() => { if (editing?.el === el && doc.activeElement !== el) stopEditing(); }, 0), {signal: off.signal});
    editing = {el, binding, off};
    el.focus({preventScroll: true});
    placeCaret(el, e);
  }

  function wireRichOnce(el, node, onInput, signal) {
    // wireRich adds listeners; wrap them so they are removed on stop.
    const add = el.addEventListener.bind(el);
    el.addEventListener = (type, fn, opts) => add(type, fn, {...(typeof opts === 'object' ? opts : {}), signal});
    try { wireRich(el, node, onInput); } finally { el.addEventListener = add; }
  }

  function stopEditing() {
    if (!editing) return;
    const {el, binding, off} = editing;
    off.abort();
    el.removeAttribute('contenteditable');
    el.removeAttribute('spellcheck');
    el.classList.remove('cms-editing', 'cms-over');
    for (const keep of el.querySelectorAll('[data-cms-keep]')) keep.removeAttribute('contenteditable');
    // Re-write from the model so the element holds exactly what is stored.
    writeText(el, getIn(store.docs()[binding.doc], binding.path) ?? '', {editor: true});
    editing = null;
  }

  function clearHover() {
    hoverEl?.classList.remove('cms-hover');
    hoverEl = null;
  }

  /* ---- item toolbar (inside the page, so it scrolls with it) ---- */

  function el(tag, attrs, ...kids) {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
    }
    n.append(...kids.filter(k => k !== '' && k != null));
    return n;
  }

  function showToolbar(item) {
    if (!item.node) return;
    if (toolbar?.item?.el === item.el) return;
    hideToolbar();
    const count = (getIn(store.docs()[item.doc], item.path) || []).length;
    const opener = item.el.querySelector('[data-case-open]');
    const btn = (label, title, fn, disabled) => el('button', {type: 'button', class: 'cms-tb-btn', title, 'aria-label': title, disabled, onclick: e => { e.preventDefault(); e.stopPropagation(); fn(); }}, label);
    const bar = el('div', {class: 'cms-ui cms-toolbar', role: 'toolbar', 'aria-label': `${item.node.itemLabel} ${item.index + 1}`},
      el('span', {class: 'cms-tb-label'}, `${item.node.itemLabel} ${item.index + 1}`),
      btn('↑', 'Move up', () => store.moveItem(item.doc, item.path, item.index, -1), item.index === 0),
      btn('↓', 'Move down', () => store.moveItem(item.doc, item.path, item.index, 1), item.index === count - 1),
      btn('⧉', 'Duplicate', () => store.duplicateItem(item.doc, item.path, item.index), count >= item.node.max),
      btn('✕', count <= item.node.min ? `At least ${item.node.min} needed` : 'Delete', () => store.deleteItem(item.doc, item.path, item.index), count <= item.node.min),
      btn('＋', `Add ${item.node.itemLabel.toLowerCase()} after this one`, () => store.addItem(item.doc, item.path, item.index + 1), count >= item.node.max),
      btn('⋯', 'All fields of this item', () => { select(item.el, {}); }),
      opener ? btn('Open case →', 'Open this case to edit it', () => { allowSiteClick = true; opener.click(); allowSiteClick = false; hideToolbar(); }) : '');
    doc.body.append(bar);
    toolbar = {el: bar, item};
    positionToolbar(item);
  }

  function positionToolbar(item) {
    if (!toolbar) return;
    const r = item.el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) { hideToolbar(); return; }
    // Above the item when there is room; otherwise below it, never on top of
    // it (the header menu sits at the very top of the page).
    const h = toolbar.el.offsetHeight;
    const top = r.top - h - 6 >= 4 ? r.top - h - 6 : r.bottom + 6;
    toolbar.el.style.top = `${top}px`;
    toolbar.el.style.left = `${Math.max(4, Math.min(r.left, doc.documentElement.clientWidth - toolbar.el.offsetWidth - 4))}px`;
  }

  function hideToolbar() {
    toolbar?.el.remove();
    toolbar = null;
  }

  return {
    load,
    setMode,
    get pageId() { return pageId; },
    refresh: () => load(pageId, {keepScroll: true}),
    stopEditing,
    isEditing: () => Boolean(editing),
    /* Update one text in place (from the inspector) without a reload. */
    updateText(docId, path) {
      if (!doc) return false;
      let found = false;
      for (const n of doc.querySelectorAll(textSel)) {
        const b = bindingOf(n);
        if (b && b.doc === docId && b.path === path) {
          if (editing?.el !== n) writeText(n, getIn(store.docs()[docId], path) ?? '', {editor: true});
          found = true;
        }
      }
      return found;
    },
    scrollToRef(docId, path) {
      if (!doc) return;
      for (const n of doc.querySelectorAll('[data-cms],[data-cms-img],[data-cms-item]')) {
        const attr = n.getAttribute('data-cms') || n.getAttribute('data-cms-img');
        const ref = attr ? absoluteRef(n, attr) : null;
        if (!ref) continue;
        const r = splitRef(pageId, ref);
        if (r.doc === docId && (r.path === path || path.startsWith(`${r.path}.`))) {
          n.scrollIntoView({block: 'center', behavior: 'smooth'});
          n.classList.add('cms-flash');
          setTimeout(() => n.classList.remove('cms-flash'), 1600);
          return;
        }
      }
    },
  };
}

