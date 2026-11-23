/* Content renderer shared by the public build (Node + linkedom) and the
   visual editor (the browser DOM inside the preview iframe).

   The HTML files of the site are the templates. They keep the approved
   markup, classes and comments; editable spots carry data-cms-* attributes
   that name a path in the content document. Rendering fills those spots from
   structured content. Nothing here ever parses content as HTML: text goes in
   as text nodes, rich text as a closed set of elements (strong, em, br), and
   every URL passes safeUrl() before it reaches an attribute.

   Template vocabulary
     data-cms="path"              text (string) or rich text (array of spans)
     data-cms-suffix="…"          literal text kept after the value (e.g. " ↗")
     data-cms-keep                child preserved when the text is replaced;
                                  ="before" keeps it in front of the text
     data-cms-attr="a:{x};b:{y}"  attribute templates; {path} placeholders
     data-cms-img="path"          <img>; its <picture> <source data-cms-avif>
     data-cms-loading="high:2 eager:4 lazy"   per-index loading in a list
     data-cms-list="path"         container; holds <template data-cms-template>
     data-cms-if="path" | "!path" keep the element only when path is truthy
     data-cms-cycle="a|b"         class chosen by list index
     data-cms-social              <ul> rendered from site.social
     data-cms-current             nav link: aria-current="page" on its page
   Placeholders: {path}, {_key}, {$n} (1-based), {$n2} (zero padded),
   {$stagger4} ((index % 4) + 1).
   Paths starting with "site." resolve against the Site Settings document;
   everything else against the current scope (page, then list item). */

export const SOCIAL_NETWORKS = [
  {key: 'instagram', label: 'Instagram'},
  {key: 'twitter', label: 'Twitter'},
  {key: 'facebook', label: 'Facebook'},
  {key: 'youtube', label: 'YouTube'},
];

const URL_ATTRS = new Set(['href', 'src', 'data-video-src', 'poster']);

/* Only these URL shapes are ever written into the page. Relative paths must
   be site-absolute ("/…") or a fragment; no protocol-relative, no
   javascript:, no data:. */
export function safeUrl(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!v || v.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(v)) return null;
  if (v.startsWith('#')) return /^#[A-Za-z0-9_=-]*$/.test(v) ? v : null;
  if (v.startsWith('/')) return v.startsWith('//') || v.includes('\\') ? null : v;
  try {
    const u = new URL(v);
    if (!['http:', 'https:', 'mailto:', 'tel:'].includes(u.protocol)) return null;
    if (u.username || u.password) return null;
    return v;
  } catch {
    return null;
  }
}

/* The home page was authored with page-relative links ("press/", "#about");
   inner pages with site-absolute ones. Content stores the absolute form and
   the home page gets its original relative spelling back. */
export function localHref(url, ctx) {
  if (!ctx?.isHome || typeof url !== 'string') return url;
  if (url.startsWith('/#')) return url.slice(1);
  if (url.startsWith('/') && !url.startsWith('//') && url.length > 1 && !url.startsWith('/assets/') && !url.startsWith('/media/')) return url.slice(1);
  return url;
}

export function getPath(scope, path) {
  if (path === '' || path == null) return scope;
  let cur = scope;
  for (const part of String(path).split('.')) {
    if (cur == null) return undefined;
    cur = cur[part];
  }
  return cur;
}

function resolve(path, scopes) {
  if (path.startsWith('site.')) return getPath(scopes.site, path.slice(5));
  if (path.startsWith('@')) {
    const [doc, ...rest] = path.slice(1).split('.');
    return getPath(scopes.docs?.[doc], rest.join('.'));
  }
  if (path.startsWith('$')) return scopes.vars?.[path];
  return getPath(scopes.item ?? scopes.page, path);
}

function truthy(v) {
  if (Array.isArray(v)) return v.length > 0 && !(v.length === 1 && v[0]?.text === '');
  if (v && typeof v === 'object') return Boolean(v.src || v.url || Object.keys(v).length);
  return Boolean(typeof v === 'string' ? v.trim() : v);
}

export function richToPlain(value) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.map(s => s?.text ?? '').join('');
}

/* ---------- writing values into elements ---------- */

const isKeep = n => n.nodeType === 1 && n.hasAttribute('data-cms-keep');

/* Removes everything but kept children and returns the node the new text
   goes in front of: the first kept child that is not marked "before". */
function clearForText(el) {
  for (const child of [...el.childNodes]) if (!isKeep(child)) child.remove();
  return [...el.childNodes].find(c => c.getAttribute('data-cms-keep') !== 'before') || null;
}

function escapeRcdata(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function writeText(el, value, ctx) {
  const doc = el.ownerDocument;
  const suffix = el.getAttribute('data-cms-suffix') || '';
  // linkedom serialises <title> text verbatim (RCDATA), so the Node build
  // escapes it here. A real browser DOM escapes on its own.
  if (el.tagName === 'TITLE') {
    const text = richToPlain(value) + suffix;
    el.textContent = ctx?.escapeRcdata ? escapeRcdata(text) : text;
    return;
  }
  const first = clearForText(el);
  const insert = node => el.insertBefore(node, first);
  if (Array.isArray(value)) {
    for (const span of value) {
      if (!span || typeof span.text !== 'string') continue;
      const parts = span.text.split('\n');
      parts.forEach((part, i) => {
        if (i > 0) insert(doc.createElement('br'));
        if (!part) return;
        let node = doc.createTextNode(part);
        const marks = Array.isArray(span.marks) ? span.marks : [];
        // Nesting order is fixed so the same spans always give the same markup.
        for (const mark of ['em', 'strong']) {
          if (!marks.includes(mark)) continue;
          const wrap = doc.createElement(mark);
          wrap.appendChild(node);
          node = wrap;
        }
        insert(node);
      });
    }
  } else {
    insert(doc.createTextNode(String(value ?? '')));
  }
  if (suffix) insert(doc.createTextNode(suffix));
}

/* Reading is the exact inverse; the editor uses it to turn what the client
   typed back into data, and the migration used it to lift content out of
   the approved pages. Anything other than text, strong/b, em/i and br is
   flattened to its text. */
export function readText(el, {rich = false} = {}) {
  const suffix = el.getAttribute?.('data-cms-suffix') || '';
  const spans = [];
  const push = (text, marks) => {
    if (!text) return;
    const last = spans[spans.length - 1];
    const key = marks.slice().sort().join(',');
    if (last && (last.marks || []).slice().sort().join(',') === key) last.text += text;
    else spans.push(marks.length ? {text, marks: [...marks].sort()} : {text});
  };
  const walk = (node, marks) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) push(child.nodeValue, marks);
      else if (child.nodeType === 1) {
        if (child.hasAttribute('data-cms-keep') || child.hasAttribute('data-cms-ui')) continue;
        const tag = child.tagName.toLowerCase();
        if (tag === 'br') push('\n', marks);
        else if (tag === 'strong' || tag === 'b') walk(child, marks.includes('strong') ? marks : [...marks, 'strong']);
        else if (tag === 'em' || tag === 'i') walk(child, marks.includes('em') ? marks : [...marks, 'em']);
        else walk(child, marks);
      }
    }
  };
  walk(el, []);
  if (suffix && spans.length) {
    const last = spans[spans.length - 1];
    if (last.text.endsWith(suffix)) last.text = last.text.slice(0, -suffix.length);
    if (!last.text) spans.pop();
  }
  if (!rich) return spans.map(s => s.text).join('');
  return spans;
}

/* ---------- images ---------- */

function srcsetString(list) {
  return list.map(([url, w]) => `${url} ${w}w`).join(', ');
}

export function writeImage(img, value, ctx, index) {
  const v = value || {};
  const src = safeUrl(v.src);
  const picture = img.parentElement?.tagName === 'PICTURE' ? img.parentElement : null;
  const avifSource = picture?.querySelector('source[data-cms-avif]');
  if (!src) {
    img.removeAttribute('src');
    img.removeAttribute('srcset');
  } else {
    img.setAttribute('src', src);
    const srcset = Array.isArray(v.srcset) ? v.srcset.filter(([u]) => safeUrl(u)) : [];
    if (srcset.length) img.setAttribute('srcset', srcsetString(srcset));
    else img.removeAttribute('srcset');
  }
  img.setAttribute('alt', typeof v.alt === 'string' ? v.alt : '');
  if (Number.isFinite(v.width) && v.width > 0) img.setAttribute('width', String(Math.round(v.width)));
  if (Number.isFinite(v.height) && v.height > 0) img.setAttribute('height', String(Math.round(v.height)));
  if (avifSource) {
    const avif = Array.isArray(v.avif) ? v.avif.filter(([u]) => safeUrl(u)) : [];
    if (avif.length) avifSource.setAttribute('srcset', srcsetString(avif));
    else if (!ctx?.editor) avifSource.remove();
    else avifSource.removeAttribute('srcset');
  }
  const rule = img.getAttribute('data-cms-loading');
  if (rule && Number.isInteger(index)) applyLoading(img, rule, index);
}

function applyLoading(img, rule, index) {
  img.removeAttribute('loading');
  img.removeAttribute('fetchpriority');
  for (const part of rule.trim().split(/\s+/)) {
    const [mode, limit] = part.split(':');
    if (limit !== undefined && index >= Number(limit)) continue;
    if (mode === 'high') img.setAttribute('fetchpriority', 'high');
    if (mode === 'lazy') img.setAttribute('loading', 'lazy');
    return;
  }
}

export function readImage(img) {
  const parse = s => (s || '').split(',').map(x => x.trim()).filter(Boolean).map(x => {
    const [url, w] = x.split(/\s+/);
    return [url, parseInt(w, 10)];
  });
  const picture = img.parentElement?.tagName === 'PICTURE' ? img.parentElement : null;
  const avif = parse(picture?.querySelector('source[type="image/avif"]')?.getAttribute('srcset'));
  const out = {src: img.getAttribute('src') || '', alt: img.getAttribute('alt') || ''};
  const srcset = parse(img.getAttribute('srcset'));
  if (srcset.length) out.srcset = srcset;
  if (avif.length) out.avif = avif;
  const w = parseInt(img.getAttribute('width'), 10);
  const h = parseInt(img.getAttribute('height'), 10);
  if (w) out.width = w;
  if (h) out.height = h;
  return out;
}

/* ---------- attribute templates ---------- */

export function parseAttrSpec(spec) {
  return spec.split(';').map(s => s.trim()).filter(Boolean).map(s => {
    const i = s.indexOf(':');
    return [s.slice(0, i).trim(), s.slice(i + 1).trim()];
  });
}

function fillTemplate(tpl, scopes, ctx, attr) {
  const whole = /^\{([^{}]+)\}$/.exec(tpl);
  if (whole) {
    let v = resolve(whole[1], scopes);
    if (v && typeof v === 'object' && !Array.isArray(v) && 'src' in v) v = v.src;
    if (Array.isArray(v)) v = richToPlain(v);
    if (v == null || v === '') return null;
    v = String(v);
    if (URL_ATTRS.has(attr)) {
      if (!safeUrl(v)) return null;
      return attr === 'href' ? localHref(v, ctx) : v;
    }
    return v;
  }
  let missing = false;
  const out = tpl.replace(/\{([^{}]+)\}/g, (_, p) => {
    const v = resolve(p, scopes);
    if (v == null || v === '') missing = true;
    return String(Array.isArray(v) ? richToPlain(v) : v ?? '');
  });
  if (missing) return null;
  if (URL_ATTRS.has(attr) && !safeUrl(out)) return null;
  return out;
}

function applyAttrs(el, scopes, ctx) {
  for (const [attr, tpl] of parseAttrSpec(el.getAttribute('data-cms-attr'))) {
    // Event handlers and inline style can never be content-driven.
    if (/^on/i.test(attr) || attr.toLowerCase() === 'style') continue;
    const value = fillTemplate(tpl, scopes, ctx, attr);
    if (value == null) el.removeAttribute(attr);
    else el.setAttribute(attr, value);
  }
}

/* ---------- social rows ---------- */

export function renderSocial(ul, site) {
  const doc = ul.ownerDocument;
  for (const li of [...ul.children]) if (!li.hasAttribute('data-cms-ui')) li.remove();
  for (const {key, label} of SOCIAL_NETWORKS) {
    const url = safeUrl(site?.social?.[key] || '');
    const li = doc.createElement('li');
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('focusable', 'false');
    const use = doc.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#i-${key}`);
    svg.appendChild(use);
    if (url && /^https:\/\//.test(url)) {
      const a = doc.createElement('a');
      a.setAttribute('href', url);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener');
      a.setAttribute('aria-label', label);
      svg.setAttribute('aria-hidden', 'true');
      // aria-hidden first, as the approved markup has it.
      svg.removeAttribute('focusable');
      svg.setAttribute('focusable', 'false');
      a.appendChild(svg);
      li.appendChild(a);
    } else {
      // No confirmed profile: the mark stays in the row as decoration, never
      // as a link that goes nowhere (PENDING.md §1).
      const span = doc.createElement('span');
      span.setAttribute('class', 'social-pending');
      span.setAttribute('aria-hidden', 'true');
      span.appendChild(svg);
      li.appendChild(span);
    }
    ul.appendChild(li);
  }
}

/* ---------- tree walk ---------- */

const BINDING_SELECTOR = '[data-cms],[data-cms-attr],[data-cms-img],[data-cms-if],[data-cms-list],[data-cms-social],[data-cms-current],[data-cms-cycle],[data-cms-preload]';

function ownedBy(el, root) {
  // An element belongs to the nearest enclosing list item or template; each
  // item is rendered in its own scope by renderList. Headings that sit in a
  // list container next to the items stay in the outer scope.
  let p = el.parentElement;
  while (p && p !== root) {
    if (p.hasAttribute('data-cms-item') || p.tagName === 'TEMPLATE') return false;
    p = p.parentElement;
  }
  return true;
}

function renderScope(root, scopes, ctx) {
  const all = [...root.querySelectorAll(BINDING_SELECTOR)].filter(el => ownedBy(el, root));
  if (root.matches?.(BINDING_SELECTOR) && root !== ctx.documentRoot) all.unshift(root);
  // Conditions first, so removed branches are not rendered at all.
  for (const el of all) {
    const cond = el.getAttribute('data-cms-if');
    if (cond == null) continue;
    const neg = cond.startsWith('!');
    const ok = truthy(resolve(neg ? cond.slice(1) : cond, scopes));
    if (ok === neg) {
      if (ctx.editor) el.setAttribute('data-cms-hidden', '');
      else el.remove();
    } else el.removeAttribute('data-cms-hidden');
  }
  const lists = [];
  for (const el of all) {
    if (!el.isConnected) continue;
    if (el.hasAttribute('data-cms-list')) {
      if (el.hasAttribute('data-cms-attr')) applyAttrs(el, scopes, ctx);
      lists.push(el);
      continue;
    }
    if (el.hasAttribute('data-cms-preload')) applyPreload(el, resolve(el.getAttribute('data-cms-preload'), scopes));
    if (el.hasAttribute('data-cms-social')) renderSocial(el, scopes.site);
    if (el.hasAttribute('data-cms-cycle') && scopes.vars) {
      const classes = el.getAttribute('data-cms-cycle').split('|');
      for (const c of classes) el.classList.remove(c);
      el.classList.add(classes[scopes.vars.$index % classes.length]);
    }
    const path = el.getAttribute('data-cms');
    if (path) {
      const value = resolve(path, scopes);
      writeText(el, value ?? '', ctx);
    }
    const img = el.getAttribute('data-cms-img');
    if (img) writeImage(el, resolve(img, scopes), ctx, scopes.vars?.$index);
    if (el.hasAttribute('data-cms-attr')) applyAttrs(el, scopes, ctx);
    if (el.hasAttribute('data-cms-current')) {
      const href = resolve(el.getAttribute('data-cms-current') || 'url', scopes);
      if (ctx.path && href === ctx.path) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    }
  }
  // Lists last: their headings (rendered above) are siblings of the items.
  for (const el of lists) if (el.isConnected) renderList(el, scopes, ctx);
}

/* The LCP preload in <head> follows the hero image: AVIF when the image
   has AVIF sizes, otherwise its own format, so a replaced photo is never
   preloaded in a format the page no longer uses. */
function applyPreload(link, value) {
  const v = value || {};
  const avif = Array.isArray(v.avif) ? v.avif.filter(([u]) => safeUrl(u)) : [];
  const set = avif.length ? avif : (Array.isArray(v.srcset) ? v.srcset.filter(([u]) => safeUrl(u)) : []);
  const href = avif.length ? (avif.find(([, w]) => w >= 1200) || avif[avif.length - 1])[0] : safeUrl(v.src);
  if (!href) { link.remove(); return; }
  const ext = /\.(\w+)$/.exec(href)?.[1];
  const type = {avif: 'image/avif', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png'}[ext];
  link.setAttribute('href', href);
  if (type) link.setAttribute('type', type); else link.removeAttribute('type');
  if (set.length) link.setAttribute('imagesrcset', srcsetString(set)); else link.removeAttribute('imagesrcset');
}

export function itemScopes(scopes, item, index) {
  return {
    ...scopes,
    item,
    vars: {
      ...scopes.rootVars,
      $index: index,
      $n: String(index + 1),
      $n2: String(index + 1).padStart(2, '0'),
      $stagger4: String((index % 4) + 1),
    },
  };
}

function renderList(container, scopes, ctx) {
  scopes = {...scopes, vars: {...scopes.rootVars, ...scopes.vars}};
  const path = container.getAttribute('data-cms-list');
  const items = resolve(path, scopes);
  const template = [...container.children].find(c => c.tagName === 'TEMPLATE' && c.hasAttribute('data-cms-template'));
  if (!template) throw new Error(`List "${path}" has no <template data-cms-template>`);
  for (const old of [...container.children]) if (old.hasAttribute('data-cms-item')) old.remove();
  const proto = (template.content || template).firstElementChild;
  if (!proto) throw new Error(`List "${path}" template is empty`);
  const limit = parseInt(container.getAttribute('data-cms-limit'), 10);
  const list = (Array.isArray(items) ? items : []).slice(0, limit > 0 ? limit : undefined);
  const firstClass = container.getAttribute('data-cms-first-class');
  list.forEach((item, index) => {
    const node = proto.cloneNode(true);
    if (firstClass && index === 0) node.classList.add(firstClass);
    node.setAttribute('data-cms-item', String(index));
    if (item?._key) node.setAttribute('data-cms-key', item._key);
    container.insertBefore(node, template);
    const sub = itemScopes(scopes, item ?? {}, index);
    // documentRoot: null makes renderScope include the item root itself.
    renderScope(node, sub, {...ctx, documentRoot: null});
  });
  if (!ctx.editor) template.remove();
}

/* Render a whole document in place.
   ctx: {page, path, isHome, editor, escapeRcdata} */
export function renderDocument(document, {page, site, docs, vars}, ctx) {
  const root = document.documentElement;
  const rootVars = {...vars};
  renderScope(root, {page, site, docs: docs || {}, rootVars, vars: rootVars}, {...ctx, documentRoot: root});
  return document;
}

/* Public output carries no editor vocabulary. */
export function stripCmsAttributes(document) {
  for (const t of [...document.querySelectorAll('template[data-cms-template]')]) t.remove();
  for (const el of [...document.querySelectorAll('*')]) {
    for (const name of [...el.getAttributeNames()]) {
      if (name === 'data-cms' || name.startsWith('data-cms-')) el.removeAttribute(name);
    }
  }
  return document;
}
