/* Forms generated from the schema: labels, limits, hints and validation
   messages all come from cms/shared/schema.mjs, so a field added there
   appears here without new UI code. */

import {h, icon} from './ui.js';
import {readText, writeText, safeUrl} from '../../shared/render.mjs';
import {getIn, newItem, clone} from './model.js';
import {pickImage, pickVideo, thumbOf} from './media.js';
import {urlKind} from '../../shared/validate.mjs';

let uid = 0;
const nextId = () => `f${++uid}`;

/* store: {get(doc, path), set(doc, path, value, {structural}), errorsFor(doc, path)} */
export function renderNode({doc, path, node, store, label = node.label, focusPath}) {
  switch (node.type) {
    case 'group': return groupField({doc, path, node, store, label, focusPath});
    case 'list': return listField({doc, path, node, store, label, focusPath});
    case 'note': return h('p', {class: 'note', text: node.label});
    default: return leafField({doc, path, node, store, label, focusPath});
  }
}

function groupField({doc, path, node, store, label, focusPath}) {
  const fs = h('fieldset', {class: 'group'}, label ? h('legend', {text: label}) : null);
  for (const [k, child] of Object.entries(node.fields)) {
    fs.append(renderNode({doc, path: path ? `${path}.${k}` : k, node: child, store, focusPath}));
  }
  return fs;
}

function listField({doc, path, node, store, label, focusPath}) {
  const items = getIn(store.get(doc), path) || [];
  const box = h('fieldset', {class: 'group group--list'}, h('legend', {text: `${label} (${items.length})`}));
  items.forEach((item, i) => {
    const itemPath = `${path}.${i}`;
    const title = summary(item, node) || `${node.itemLabel} ${i + 1}`;
    const details = h('details', {class: 'item', open: focusPath?.startsWith(`${itemPath}.`) || focusPath === itemPath || items.length === 1},
      h('summary', {}, h('span', {class: 'item-n', text: String(i + 1).padStart(2, '0')}), h('span', {class: 'item-title', text: title})),
      itemTools({doc, path, node, store, i, count: items.length}));
    for (const [k, child] of Object.entries(node.item)) details.append(renderNode({doc, path: `${itemPath}.${k}`, node: child, store, focusPath}));
    box.append(details);
  });
  box.append(h('button', {type: 'button', class: 'btn btn--ghost btn--add', disabled: items.length >= node.max,
    title: items.length >= node.max ? `There can be at most ${node.max}.` : null,
    onclick: () => {
      const next = clone(items);
      next.push(newItem(node, items.at(-1)));
      store.set(doc, path, next, {structural: true, focus: `${path}.${next.length - 1}`});
    }}, icon('plus'), `Add ${node.itemLabel.toLowerCase()}`));
  return box;
}

export function itemTools({doc, path, node, store, i, count}) {
  const items = () => clone(getIn(store.get(doc), path) || []);
  const move = d => {
    const next = items();
    const [it] = next.splice(i, 1);
    next.splice(i + d, 0, it);
    store.set(doc, path, next, {structural: true, focus: `${path}.${i + d}`});
  };
  return h('div', {class: 'item-tools'},
    h('button', {type: 'button', class: 'icon-btn', 'aria-label': 'Move up', title: 'Move up', disabled: i === 0, onclick: () => move(-1)}, icon('up')),
    h('button', {type: 'button', class: 'icon-btn', 'aria-label': 'Move down', title: 'Move down', disabled: i === count - 1, onclick: () => move(1)}, icon('down')),
    h('button', {type: 'button', class: 'icon-btn', 'aria-label': 'Duplicate', title: 'Duplicate', disabled: count >= node.max, onclick: () => {
      const next = items();
      const copy = clone(next[i]);
      copy._key = newItem(node)._key;
      next.splice(i + 1, 0, copy);
      store.set(doc, path, next, {structural: true, focus: `${path}.${i + 1}`});
    }}, icon('copy')),
    h('button', {type: 'button', class: 'icon-btn icon-btn--danger', 'aria-label': 'Delete', title: count <= node.min ? `At least ${node.min} needed` : 'Delete', disabled: count <= node.min, onclick: async () => {
      if (!(await store.confirmDelete(node.itemLabel))) return;
      const next = items();
      next.splice(i, 1);
      store.set(doc, path, next, {structural: true});
    }}, icon('trash')));
}

function summary(item, node) {
  for (const [k, f] of Object.entries(node.item)) {
    const v = item?.[k];
    if (f.type === 'text' && v) return v;
    if (f.type === 'rich' && Array.isArray(v) && v.length) return v.map(s => s.text).join('').replace(/\n/g, ' ');
    if (f.type === 'group' && v?.label) return v.label;
  }
  return '';
}

function counter(len, max) {
  const c = h('span', {class: 'count', text: `${len}/${max}`});
  if (len > max * 0.9) c.classList.add('is-near');
  return c;
}

function leafField({doc, path, node, store, label, focusPath}) {
  const id = nextId();
  const value = getIn(store.get(doc), path);
  const err = h('p', {class: 'field-error', id: `${id}-err`, 'aria-live': 'polite'});
  const showErrors = () => {
    const errors = store.errorsFor?.(doc, path) || [];
    err.textContent = errors.map(e => e.message).join(' ');
  };
  const wrap = h('div', {class: `field field--${node.type}`, dataset: {path: `${doc}:${path}`}});
  const lab = h('label', {class: 'field-label', for: id, text: label});
  const hint = node.hint ? h('p', {class: 'field-hint', id: `${id}-hint`, text: node.hint}) : null;
  const describedBy = [hint && `${id}-hint`, `${id}-err`].filter(Boolean).join(' ');
  let control;

  switch (node.type) {
    case 'text': {
      control = node.multiline
        ? h('textarea', {id, class: 'input', rows: Math.min(8, Math.max(2, Math.ceil((value || '').length / 60))), maxlength: node.max, 'aria-describedby': describedBy})
        : h('input', {id, class: 'input', type: node.format === 'email' ? 'email' : 'text', maxlength: node.max, 'aria-describedby': describedBy});
      control.value = value || '';
      const c = counter((value || '').length, node.max);
      lab.append(c);
      control.addEventListener('input', () => {
        c.textContent = `${control.value.length}/${node.max}`;
        c.classList.toggle('is-near', control.value.length > node.max * 0.9);
        store.set(doc, path, control.value);
      });
      break;
    }
    case 'rich': {
      control = h('div', {id, class: 'input input--rich', contenteditable: 'true', role: 'textbox', 'aria-multiline': String(node.breaks), 'aria-describedby': describedBy, 'aria-labelledby': `${id}-l`});
      lab.id = `${id}-l`;
      lab.removeAttribute('for');
      writeText(control, value || [], {});
      const tools = h('span', {class: 'rich-tools'},
        node.marks.includes('strong') ? h('button', {type: 'button', class: 'mini', title: 'Bold (Ctrl+B)', onmousedown: e => { e.preventDefault(); document.execCommand('bold'); }}, h('b', {text: 'B'})) : null,
        node.marks.includes('em') ? h('button', {type: 'button', class: 'mini', title: 'Italic (Ctrl+I)', onmousedown: e => { e.preventDefault(); document.execCommand('italic'); }}, h('i', {text: 'I'})) : null);
      lab.append(tools);
      wireRich(control, node, () => store.set(doc, path, readText(control, {rich: true})));
      break;
    }
    case 'url': {
      control = h('input', {id, class: 'input', type: 'text', inputmode: 'url', spellcheck: false, placeholder: node.kinds?.includes('external') ? 'https://' : '/contact/ or https://…', 'aria-describedby': describedBy});
      control.value = value || '';
      const check = () => {
        const v = control.value.trim();
        let msg = '';
        if (v && !safeUrl(v)) msg = 'This is not a valid link. Use a full address starting with https://, or a page of this site such as /contact/.';
        else if (v && node.kinds && !node.kinds.includes(urlKind(v))) msg = 'Use a full web address starting with https://.';
        err.textContent = msg;
        control.setAttribute('aria-invalid', msg ? 'true' : 'false');
        return !msg;
      };
      control.addEventListener('input', () => { if (check()) store.set(doc, path, control.value.trim()); });
      control.addEventListener('blur', check);
      const v = (value || '').trim();
      const open = v && safeUrl(v) ? h('a', {class: 'mini-link', href: v.startsWith('/') ? `https://aringleb.com${v}` : v, target: '_blank', rel: 'noopener noreferrer'}, icon('external'), 'Open') : null;
      if (open) lab.append(open);
      break;
    }
    case 'image': {
      const thumb = thumbOf(value);
      control = h('button', {id, type: 'button', class: 'img-field', 'aria-describedby': describedBy, onclick: async () => {
        const next = await pickImage({field: node, current: value});
        if (next === undefined) return;
        store.set(doc, path, next, {structural: true});
      }}, thumb ? h('img', {src: thumb, alt: ''}) : h('span', {class: 'img-empty'}, icon('image')),
      h('span', {class: 'img-meta'}, h('strong', {text: thumb ? 'Replace image' : 'Add image'}), h('span', {class: 'muted', text: value?.alt ? `“${value.alt}”` : thumb ? 'No description yet' : ''})));
      break;
    }
    case 'video': {
      control = h('button', {id, type: 'button', class: 'img-field', 'aria-describedby': describedBy, onclick: async () => {
        const next = await pickVideo({field: node, current: value});
        if (next === undefined) return;
        store.set(doc, path, next, {structural: true});
      }}, h('span', {class: 'img-empty'}, icon('photo')), h('span', {class: 'img-meta'}, h('strong', {text: value?.src ? 'Replace video' : 'Add video'}), h('span', {class: 'muted', text: value?.src ? value.src.split('/').pop() : 'No video: the cover image is shown'})));
      break;
    }
    case 'toggle': {
      control = h('input', {id, type: 'checkbox', class: 'switch', role: 'switch', checked: Boolean(value), 'aria-describedby': describedBy});
      control.addEventListener('change', () => store.set(doc, path, control.checked, {structural: true}));
      wrap.classList.add('field--inline');
      wrap.append(...[control, lab, hint, err].filter(Boolean));
      showErrors();
      return wrap;
    }
    case 'select': {
      control = h('select', {id, class: 'input', 'aria-describedby': describedBy}, node.options.map(o => h('option', {value: o.value, text: o.label, selected: o.value === value})));
      control.addEventListener('change', () => store.set(doc, path, control.value, {structural: true}));
      break;
    }
    case 'trackingId': {
      control = h('input', {id, class: 'input input--mono', type: 'text', spellcheck: false, autocomplete: 'off', placeholder: node.example, maxlength: 24, 'aria-describedby': describedBy});
      control.value = value || '';
      control.addEventListener('input', () => {
        const v = control.value.trim().toUpperCase();
        const ok = !v || new RegExp(node.pattern).test(v);
        err.textContent = ok ? '' : `This does not look right. It should look like ${node.example}.`;
        control.setAttribute('aria-invalid', ok ? 'false' : 'true');
        if (ok) store.set(doc, path, v);
      });
      break;
    }
    default:
      control = h('span', {text: `(${node.type})`});
  }
  wrap.append(...[lab, control, hint, err].filter(Boolean));
  showErrors();
  if (focusPath === path) queueMicrotask(() => { wrap.scrollIntoView({block: 'center'}); control.focus?.({preventScroll: true}); wrap.classList.add('is-focus'); });
  return wrap;
}

/* Shared rules for any rich-text box, in the form or on the page itself:
   plain-text paste, only the formatting the field allows, Enter only where
   line breaks are allowed. */
export function wireRich(el, node, onChange) {
  el.addEventListener('keydown', e => {
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && ['b', 'i', 'u'].includes(k)) {
      e.preventDefault();
      if (k === 'b' && node.marks?.includes('strong')) el.ownerDocument.execCommand('bold');
      if (k === 'i' && node.marks?.includes('em')) el.ownerDocument.execCommand('italic');
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (node.breaks) el.ownerDocument.execCommand('insertLineBreak');
    }
  });
  el.addEventListener('paste', e => {
    e.preventDefault();
    let text = (e.clipboardData || window.clipboardData).getData('text/plain');
    if (!node.breaks && !node.multiline) text = text.replace(/\s*\n\s*/g, ' ');
    el.ownerDocument.execCommand('insertText', false, text);
  });
  el.addEventListener('drop', e => e.preventDefault());
  el.addEventListener('input', onChange);
}
