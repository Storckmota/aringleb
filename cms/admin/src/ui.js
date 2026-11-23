/* Tiny DOM helpers. Text is always set as text; nothing here takes HTML. */

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

export const icon = name => {
  const paths = {
    check: 'M5 12.5l4.2 4.2L19 7',
    up: 'M12 19V5M6 11l6-6 6 6',
    down: 'M12 5v14M6 13l6 6 6-6',
    plus: 'M12 5v14M5 12h14',
    trash: 'M5 7h14M10 11v6M14 11v6M7 7l1 12h8l1-12M9 7V4h6v3',
    copy: 'M8 8h11v11H8zM5 16V5h11',
    image: 'M4 5h16v14H4zM4 15l5-5 5 5 2-2 4 4M15 9.5a1 1 0 1 0 0-.01',
    link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
    eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    close: 'M6 6l12 12M18 6L6 18',
    desktop: 'M3 5h18v11H3zM8 20h8M12 16v4',
    tablet: 'M6 3h12v18H6zM11 18h2',
    phone: 'M8 3h8v18H8zM11 18h2',
    history: 'M4 12a8 8 0 1 0 2.3-5.7L4 8.6M4 4v4.6h4.6M12 8v4l3 2',
    gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 13a7.5 7.5 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-1.7-1L15 3.5h-4l-.3 2.5a7.6 7.6 0 0 0-1.7 1l-2.4-1-2 3.4 2 1.6a7.5 7.5 0 0 0 0 2l-2 1.6 2 3.4 2.4-1c.5.4 1.1.8 1.7 1l.3 2.5h4l.3-2.5c.6-.2 1.2-.6 1.7-1l2.4 1 2-3.4z',
    chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
    photo: 'M3 6h4l2-2h6l2 2h4v13H3zM12 16a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
    menu: 'M4 7h16M4 12h16M4 17h16',
    out: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
    search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
    external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
    case: 'M9 18l6-6-6-6',
    page: 'M6 3h9l4 4v14H6zM14 3v5h5',
  };
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'ic');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', paths[name] || paths.page);
  svg.append(p);
  return svg;
};

let toastHost;
export function toast(message, {kind = 'info', timeout = 4500} = {}) {
  toastHost ??= document.body.appendChild(h('div', {class: 'toasts', role: 'status', 'aria-live': 'polite'}));
  const t = h('div', {class: `toast toast--${kind}`}, message);
  toastHost.append(t);
  setTimeout(() => t.classList.add('is-out'), timeout);
  setTimeout(() => t.remove(), timeout + 400);
}

/* Modal dialog on <dialog>: focus is trapped and Escape closes. */
export function dialog({title, body, actions = [], wide = false, onClose}) {
  const dlg = h('dialog', {class: `dlg${wide ? ' dlg--wide' : ''}`, 'aria-labelledby': 'dlg-title'});
  const close = value => {
    dlg.close();
    dlg.remove();
    onClose?.(value);
  };
  const head = h('header', {class: 'dlg-head'},
    h('h2', {id: 'dlg-title', text: title}),
    h('button', {class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => close(null)}, icon('close')));
  const foot = h('footer', {class: 'dlg-foot'}, actions.map(a => h('button', {
    type: 'button',
    class: a.primary ? 'btn btn--primary' : a.danger ? 'btn btn--danger' : 'btn',
    disabled: a.disabled,
    onclick: async e => {
      if (a.onClick) {
        const keep = await a.onClick(e, close);
        if (keep === false) return;
      }
      close(a.value ?? null);
    },
  }, a.label)));
  dlg.append(head, h('div', {class: 'dlg-body'}, body), actions.length ? foot : null);
  dlg.addEventListener('cancel', e => { e.preventDefault(); close(null); });
  document.body.append(dlg);
  dlg.showModal();
  return {el: dlg, close, foot};
}

export function confirmDialog({title, message, confirm = 'OK', danger = false}) {
  return new Promise(resolve => {
    dialog({
      title,
      body: h('p', {class: 'dlg-text', text: message}),
      actions: [
        {label: 'Cancel', value: false},
        {label: confirm, value: true, primary: !danger, danger},
      ],
      onClose: v => resolve(Boolean(v)),
    });
  });
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
