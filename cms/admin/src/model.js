/* Content model helpers for the editor: paths, defaults, list operations. */

import {SCHEMA, fieldAt} from '../../shared/schema.mjs';

export const clone = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

export function getIn(obj, path) {
  return String(path).split('.').filter(Boolean).reduce((v, k) => (v == null ? undefined : v[k]), obj);
}

export function setIn(obj, path, value) {
  const parts = String(path).split('.').filter(Boolean);
  let cur = obj;
  parts.slice(0, -1).forEach((k, i) => {
    if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = /^\d+$/.test(parts[i + 1]) ? [] : {};
    cur = cur[k];
  });
  cur[parts.at(-1)] = value;
}

/* "site.nav.2.label" on the home page → {doc: 'site', path: 'nav.2.label'} */
export function splitRef(pageId, ref) {
  if (ref.startsWith('site.')) return {doc: 'site', path: ref.slice(5)};
  if (ref.startsWith('@')) {
    const [doc, ...rest] = ref.slice(1).split('.');
    return {doc, path: rest.join('.')};
  }
  return {doc: pageId, path: ref};
}

export function newKey(prefix = 'item') {
  const r = crypto.getRandomValues(new Uint32Array(2));
  return `${prefix.replace(/[^a-z0-9-]/g, '').slice(0, 20) || 'item'}-${r[0].toString(36)}${r[1].toString(36)}`.slice(0, 40);
}

export function emptyValue(node) {
  switch (node.type) {
    case 'group': return Object.fromEntries(Object.entries(node.fields).filter(([, f]) => f.type !== 'note').map(([k, f]) => [k, emptyValue(f)]));
    case 'list': return [];
    case 'rich': return [];
    case 'image': return node.optional ? null : {src: '', alt: ''};
    case 'video': return null;
    case 'toggle': return false;
    case 'select': return node.options[0].value;
    default: return '';
  }
}

/* A new list item starts as a copy of its neighbour's shape with the
   visible text cleared, so the layout keeps working and the client sees
   exactly which spots to fill. */
export function newItem(listNode, like) {
  const item = emptyValue({type: 'group', fields: listNode.item});
  if (like) {
    for (const [k, f] of Object.entries(listNode.item)) {
      if (['select', 'toggle'].includes(f.type)) item[k] = clone(like[k]);
      if (f.type === 'group') item[k] = clone(like[k]);
      if (f.type === 'text' && /label/i.test(k) && like[k]) item[k] = like[k];
    }
    // Keep button labels, clear their links.
    for (const [k, f] of Object.entries(listNode.item)) if (f.type === 'group' && item[k]?.url !== undefined) item[k].url = '';
  }
  item._key = newKey(listNode.itemLabel.toLowerCase());
  return item;
}

export function listNodeFor(doc, path) {
  const node = fieldAt(doc, path);
  return node?.type === 'list' ? node : null;
}

export {SCHEMA, fieldAt};

export function plain(value) {
  if (Array.isArray(value)) return value.map(s => s.text).join('');
  if (value && typeof value === 'object') return value.alt || value.src || '';
  return String(value ?? '');
}

export function relTime(iso) {
  const d = new Date(iso);
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return d.toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric'}) + ', ' + d.toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'});
}
