/* Aringleb CMS — editor application. */

import './admin.css';
import {api, setCsrf, onSignOut, ApiError} from './api.js';
import {h, icon, toast, dialog, confirmDialog} from './ui.js';
import {SCHEMA, PAGES, DOC_IDS} from '../../shared/schema.mjs';
import {trackingWarnings, enabledIds} from '../../shared/tracking.mjs';
import {getIn, setIn, clone, newItem, fieldAt, relTime} from './model.js';
import {renderNode, itemTools} from './forms.js';
import {createCanvas} from './canvas.js';
import {pickImage, renderLibrary} from './media.js';
import {passwordProblem} from '../../worker/src/auth.mjs';
import {signInWithPasskey, registerPasskey, deviceLabel} from './passkey.js';
import {writeText} from '../../shared/render.mjs';
import {createNews} from './news.js';

const root = document.getElementById('app');
const DOC_LABEL = {...Object.fromEntries(Object.entries(PAGES).map(([k, v]) => [k, v.label])), site: 'Site Settings', tracking: 'Tracking & Integrations', news: 'News articles'};

const state = {
  user: null,
  environment: 'production', // 'development' on the dev Worker: no website is connected
  docs: {},
  revs: {},
  serverErrors: {},
  dirty: new Set(),
  saving: new Set(),
  unpublished: new Set(),
  draftOnly: false, // the last News save changed only drafts (nothing to publish)
  release: null,
  saveTimers: {},
  saveError: null,
  conflict: false,
};

/* ------------------------------------------------------------------ boot */

onSignOut(() => {
  if (state.user) toast('Your session ended. Please sign in again.', {kind: 'error'});
  state.user = null;
  renderLogin();
});

const INVITE = /^#\/invite\/([A-Za-z0-9_-]{20,100})$/;

// An invite link pasted into a tab where the editor is already open only
// changes the #fragment, so it must be noticed without a reload.
window.addEventListener('hashchange', () => {
  const invite = INVITE.exec(location.hash);
  if (invite) renderInvite(invite[1]);
});

async function boot() {
  // Asked first, signed in or not: it also says whether this is the
  // development CMS, which every screen (invite and sign-in too) must show.
  let me = null;
  try {
    me = await api('/api/auth/me');
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 401)) return fatal(err);
    state.passwordLogin = Boolean(err.body?.passwordLogin);
    state.environment = err.body?.environment === 'development' ? 'development' : 'production';
  }
  const invite = INVITE.exec(location.hash);
  if (invite) return renderInvite(invite[1]);
  if (!me) return renderLogin();
  try {
    setCsrf(me.csrf);
    state.user = me.user;
    state.passwordLogin = me.passwordLogin;
    state.environment = me.environment === 'development' ? 'development' : 'production';
    await loadDocs();
    renderShell();
  } catch (err) {
    fatal(err);
  }
}

async function enter(res) {
  setCsrf(res.csrf);
  state.user = res.user;
  await loadDocs();
  if (location.hash.startsWith('#/invite/')) history.replaceState(null, '', '#/news/new');
  renderShell();
}

function fatal(err) {
  root.replaceChildren(h('main', {class: 'login'}, h('div', {class: 'login-card'},
    h('p', {class: 'brand', text: 'A — R'}), h('h1', {text: 'The CMS could not start'}), h('p', {class: 'muted', text: err.message}),
    h('button', {class: 'btn btn--primary', type: 'button', onclick: () => location.reload()}, 'Try again'))));
}

async function loadDocs() {
  const res = await api('/api/docs');
  for (const id of DOC_IDS) {
    if (!res.docs[id]) continue;
    state.docs[id] = res.docs[id].data;
    state.revs[id] = res.docs[id].rev;
  }
  state.release = res.release;
  state.unpublished = new Set(res.changed);
}

/* ----------------------------------------------------------------- login */

function renderLogin() {
  document.title = 'Sign in · Aringleb CMS';
  const msg = h('p', {class: 'form-msg', role: 'alert'});
  const passkeyBtn = h('button', {class: 'btn btn--primary btn--block btn--tall', type: 'button', onclick: async () => {
    msg.textContent = '';
    passkeyBtn.disabled = true;
    passkeyBtn.textContent = 'Waiting for your device…';
    try {
      await enter(await signInWithPasskey());
    } catch (err) {
      msg.textContent = err.message;
      passkeyBtn.disabled = false;
      passkeyBtn.textContent = 'Sign in';
    }
  }}, 'Sign in');
  const card = h('div', {class: 'login-card'},
    h('p', {class: 'brand', text: 'A — R'}),
    h('h1', {text: 'Website editor'}),
    isDev() ? h('p', {class: 'env-note', role: 'note', text: DEV_NOTE}) : null,
    h('p', {class: 'muted', text: 'Sign in to edit aringleb.com with your passkey — Face ID, your fingerprint, Windows Hello or your device PIN.'}),
    passkeyBtn, msg,
    h('p', {class: 'muted small', text: 'New phone or computer? Sign in on a device you already use, then choose “Add another device” in the menu. Lost access? Ask your website administrator for a new setup link.'}));
  if (state.passwordLogin) card.append(passwordForm());
  root.replaceChildren(h('main', {class: 'login'}, card));
  passkeyBtn.focus();
}

/* One-time link from an invite: create the passkey, then go straight in. */
function renderInvite(token) {
  document.title = 'Set up sign-in · Aringleb CMS';
  const msg = h('p', {class: 'form-msg', role: 'alert'});
  const btn = h('button', {class: 'btn btn--primary btn--block btn--tall', type: 'button', onclick: async () => {
    msg.textContent = '';
    btn.disabled = true;
    btn.textContent = 'Waiting for your device…';
    try {
      await enter(await registerPasskey(token, deviceLabel()));
      toast('You are set up. Next time, just press “Sign in”.', {kind: 'ok', timeout: 7000});
    } catch (err) {
      msg.textContent = err.message;
      btn.disabled = false;
      btn.textContent = 'Create my passkey';
    }
  }}, 'Create my passkey');
  root.replaceChildren(h('main', {class: 'login'}, h('div', {class: 'login-card'},
    h('p', {class: 'brand', text: 'A — R'}),
    h('h1', {text: 'Set up your sign-in'}),
    h('p', {class: 'muted', text: 'The editor uses a passkey instead of a password. Your phone or computer will ask for Face ID, your fingerprint, Windows Hello or your PIN, and remember the key. Nobody else can use it, and there is no password to forget or steal.'}),
    btn, msg,
    h('p', {class: 'muted small', text: 'This link works once. If it has expired, ask your website administrator for a new one.'}))));
  btn.focus();
}

/* E-mail + password, only where PASSWORD_LOGIN is switched on (development). */
function passwordForm() {
  const email = h('input', {class: 'input', id: 'email', type: 'email', autocomplete: 'username', required: true});
  const pw = h('input', {class: 'input', id: 'password', type: 'password', autocomplete: 'current-password', required: true});
  const msg = h('p', {class: 'form-msg', role: 'alert'});
  const btn = h('button', {class: 'btn btn--block', type: 'submit'}, 'Sign in with password');
  const form = h('form', {class: 'login-alt', novalidate: true, onsubmit: async e => {
    e.preventDefault();
    msg.textContent = '';
    if (!email.value || !pw.value) { msg.textContent = 'Please enter your e-mail and password.'; return; }
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    try {
      await enter(await api('/api/auth/login', {method: 'POST', body: {email: email.value, password: pw.value}}));
    } catch (err) {
      msg.textContent = err.message;
      btn.disabled = false;
      btn.textContent = 'Sign in with password';
      pw.select();
    }
  }},
  h('p', {class: 'muted small', text: 'Development only: e-mail and password.'}),
  h('label', {class: 'field-label', for: 'email', text: 'E-mail'}), email,
  h('label', {class: 'field-label', for: 'password', text: 'Password'}), pw,
  msg, btn);
  return form;
}

/* ----------------------------------------------------------------- store */

const store = {
  docs: () => state.docs,
  get: doc => state.docs[doc],
  errorsFor: (doc, path) => (state.serverErrors[doc] || []).filter(e => e.path === path),
  set(doc, path, value, opts = {}) {
    if (path) setIn(state.docs[doc], path, value);
    else state.docs[doc] = value;
    markDirty(doc);
    if (opts.structural) {
      if (view.canvas && (doc === view.canvas.pageId || doc === 'site' || pageUses(view.canvas.pageId, doc))) view.canvas.refresh();
      if (view.rerenderSide) view.rerenderSide(opts.focus);
      if (view.rerenderScreen) view.rerenderScreen();
    } else if (!opts.fromCanvas) {
      if (view.canvas && !view.canvas.updateText(doc, path) && (doc === view.canvas.pageId || doc === 'site' || pageUses(view.canvas.pageId, doc))) scheduleRefresh();
    } else {
      syncInspector(doc, path, value);
    }
  },
  confirmDelete: label => confirmDialog({title: `Delete this ${label.toLowerCase()}?`, message: 'It disappears from the page. Until you publish, the website is unchanged, and you can always restore an earlier version under History.', confirm: 'Delete', danger: true}),
  moveItem(doc, path, i, d) {
    const list = clone(getIn(state.docs[doc], path));
    const [it] = list.splice(i, 1);
    list.splice(i + d, 0, it);
    this.set(doc, path, list, {structural: true, focus: `${path}.${i + d}`});
  },
  duplicateItem(doc, path, i) {
    const list = clone(getIn(state.docs[doc], path));
    const copy = clone(list[i]);
    copy._key = newItem(fieldAt(doc, path))._key;
    list.splice(i + 1, 0, copy);
    this.set(doc, path, list, {structural: true, focus: `${path}.${i + 1}`});
  },
  async deleteItem(doc, path, i) {
    if (!(await this.confirmDelete(fieldAt(doc, path).itemLabel))) return;
    const list = clone(getIn(state.docs[doc], path));
    list.splice(i, 1);
    this.set(doc, path, list, {structural: true});
    view.select?.(null);
  },
  addItem(doc, path, at) {
    const node = fieldAt(doc, path);
    const list = clone(getIn(state.docs[doc], path) || []);
    if (list.length >= node.max) { toast(`There can be at most ${node.max}.`); return; }
    list.splice(at, 0, newItem(node, list[at - 1] || list[0]));
    this.set(doc, path, list, {structural: true, focus: `${path}.${at}`});
    view.select?.({item: {doc, path, index: at}});
    toast(`New ${node.itemLabel.toLowerCase()} added. Fill it in on the right.`);
  },
};

function pageUses(pageId, doc) {
  return (pageId === 'home' && doc === 'insights') || (pageId === 'press' && doc === 'news');
}

let refreshTimer;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => view.canvas?.refresh(), 500);
}

function syncInspector(doc, path, value) {
  const field = document.querySelector(`.inspector [data-path="${CSS.escape(`${doc}:${path}`)}"]`);
  if (!field) return;
  const input = field.querySelector('input.input, textarea.input');
  if (input && document.activeElement !== input && typeof value === 'string') input.value = value;
  const rich = field.querySelector('.input--rich');
  if (rich && document.activeElement !== rich && Array.isArray(value)) {
    writeText(rich, value, {});
  }
}

function markDirty(doc) {
  state.dirty.add(doc);
  // News: whether an edit reaches the website (only articles "On the website"
  // do) is known once it is saved; the server answers with the save.
  if (doc !== 'news') state.unpublished.add(doc);
  clearTimeout(state.saveTimers[doc]);
  state.saveTimers[doc] = setTimeout(() => save(doc), 900);
  updateStatus();
}

async function save(doc) {
  if (state.saving.has(doc)) { state.saveTimers[doc] = setTimeout(() => save(doc), 400); return; }
  if (!state.dirty.has(doc) || state.conflict) return;
  state.dirty.delete(doc);
  state.saving.add(doc);
  updateStatus();
  try {
    const res = await api(`/api/docs/${doc}`, {method: 'PUT', body: {rev: state.revs[doc], data: state.docs[doc]}});
    state.revs[doc] = res.rev;
    if (typeof res.unpublished === 'boolean') {
      state.unpublished[res.unpublished ? 'add' : 'delete'](doc);
      state.draftOnly = !res.unpublished;
    }
    state.serverErrors[doc] = res.errors || [];
    state.saveError = null;
    if (res.warnings) view.onWarnings?.(res.warnings);
    if (res.errors?.length) view.rerenderSide?.();
  } catch (err) {
    state.dirty.add(doc);
    if (err.status === 409) {
      state.conflict = true;
      dialog({
        title: 'This page was changed somewhere else',
        body: h('p', {class: 'dlg-text', text: 'Someone (or another window) saved this page after you opened it. To avoid overwriting their work, reload to see the latest version. Your last few seconds of typing on this page may need to be redone.'}),
        actions: [{label: 'Reload now', primary: true, onClick: () => { state.dirty.clear(); location.reload(); }}],
      });
    } else {
      state.saveError = err.message;
      state.saveTimers[doc] = setTimeout(() => save(doc), 5000);
    }
  } finally {
    state.saving.delete(doc);
    updateStatus();
  }
}

async function flushSaves() {
  for (const doc of [...state.dirty]) {
    clearTimeout(state.saveTimers[doc]);
    await save(doc);
  }
  while (state.saving.size) await new Promise(r => setTimeout(r, 100));
}

window.addEventListener('beforeunload', e => {
  if (state.dirty.size || state.saving.size) { e.preventDefault(); e.returnValue = ''; }
});

/* ----------------------------------------------------------------- shell */

const view = {};
const isDev = () => state.environment === 'development';
const DEV_NOTE = 'Development — not connected to aringleb.com. Publishing here saves a version in this test CMS only; the website does not change.';

// News comes first: creating an article is the most frequent task, and the
// screen the editor opens on.
const NAV = [
  ['News', [{route: 'news/new', label: 'Create an Article', icon: 'plus'}, {route: 'news', label: 'Articles', icon: 'page'}]],
  ['Pages', Object.entries(PAGES).map(([id, p]) => ({route: `page/${id}`, label: p.label, icon: 'page'}))],
  ['Settings', [{route: 'site', label: 'Site Settings', icon: 'gear'}, {route: 'tracking', label: 'Tracking & Integrations', icon: 'chart'}]],
  ['Library', [{route: 'media', label: 'Media', icon: 'photo'}, {route: 'history', label: 'History', icon: 'history'}]],
];

function renderShell() {
  const status = h('div', {class: 'status', role: 'status', 'aria-live': 'polite'});
  const publishBtn = h('button', {type: 'button', class: 'btn btn--primary btn--publish', onclick: openPublish}, 'Publish');
  const nav = h('nav', {class: 'sidenav', 'aria-label': 'Editor'},
    h('a', {class: 'brand-link', href: '#/news/new'}, h('span', {class: 'brand', text: 'A — R'}), h('span', {class: 'brand-sub', text: 'Website editor'})),
    isDev() ? h('p', {class: 'env-note', role: 'note', text: DEV_NOTE}) : null,
    NAV.map(([group, items]) => h('div', {class: 'nav-group'}, h('p', {class: 'nav-h', text: group}),
      items.map(i => h('a', {href: `#/${i.route}`, class: 'nav-link', dataset: {route: i.route}}, icon(i.icon), h('span', {text: i.label}), h('span', {class: 'dot', title: 'Unpublished changes', hidden: true}))))),
    h('div', {class: 'nav-foot'},
      h('p', {class: 'muted small', text: `Signed in as ${state.user.name}`}),
      h('button', {type: 'button', class: 'btn btn--ghost btn--sm', onclick: addDevice}, 'Add another device'),
      state.passwordLogin ? h('button', {type: 'button', class: 'btn btn--ghost btn--sm', onclick: changePassword}, 'Change password') : null,
      h('button', {type: 'button', class: 'btn btn--ghost btn--sm', onclick: signOut}, icon('out'), 'Sign out')));
  const menuBtn = h('button', {type: 'button', class: 'icon-btn menu-btn', 'aria-label': 'Menu', 'aria-expanded': 'false', onclick: () => {
    const open = !document.body.classList.contains('nav-open');
    document.body.classList.toggle('nav-open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
  }}, icon('menu'));
  const title = h('h1', {class: 'top-title'});
  const tools = h('div', {class: 'top-tools'});
  // Always visible, also on a phone where the side menu is folded away.
  const envPill = isDev() ? h('span', {class: 'env-pill', title: DEV_NOTE, text: 'Development'}) : null;
  const top = h('header', {class: 'topbar'}, menuBtn, envPill, title, tools, status, publishBtn);
  const main = h('main', {class: 'main', id: 'main'});
  root.replaceChildren(h('div', {class: 'app'}, nav, h('div', {class: 'work'}, top, main), h('div', {class: 'scrim', onclick: () => document.body.classList.remove('nav-open')})));
  view.status = status;
  view.publishBtn = publishBtn;
  view.title = title;
  view.tools = tools;
  view.main = main;
  view.nav = nav;
  view.news = createNews({state, store, view, flushSaves, updateStatus});
  window.onhashchange = route;
  route();
  pollStatus();
}

function updateStatus() {
  if (!view.status) return;
  const s = view.status;
  s.className = 'status';
  if (state.conflict) { s.classList.add('is-error'); s.textContent = 'Not saved: changed elsewhere'; }
  else if (state.saving.size) { s.classList.add('is-busy'); s.textContent = 'Saving…'; }
  else if (state.saveError) { s.classList.add('is-error'); s.textContent = `Not saved yet — retrying. ${state.saveError}`; }
  else if (state.dirty.size) { s.textContent = 'Unsaved changes…'; }
  else { s.classList.add('is-ok'); s.textContent = state.unpublished.size || state.draftOnly ? 'Draft saved' : isDev() ? 'Everything is published (development only)' : 'Everything is published'; }
  const n = state.unpublished.size;
  view.publishBtn.disabled = n === 0;
  view.publishBtn.textContent = n ? `Publish${n ? ` (${n})` : ''}` : 'Published';
  view.publishBtn.title = n ? `Unpublished changes on: ${[...state.unpublished].map(d => DOC_LABEL[d]).join(', ')}`
    : state.draftOnly ? 'The website shows the latest version. Draft articles stay in the editor until they are set to “On the website”.'
    : 'The website shows the latest version';
  for (const link of view.nav.querySelectorAll('.nav-link')) {
    const r = link.dataset.route;
    const doc = r.startsWith('page/') ? r.slice(5) : r;
    link.querySelector('.dot').hidden = !state.unpublished.has(doc);
  }
}

function route() {
  if (INVITE.test(location.hash)) return; // handled by the invite screen
  document.body.classList.remove('nav-open');
  const r = (location.hash.replace(/^#\/?/, '') || 'news/new');
  // An open article highlights "Articles".
  const navRoute = /^news\/[a-z0-9-]+$/.test(r) && r !== 'news/new' ? 'news' : r;
  for (const a of view.nav.querySelectorAll('.nav-link')) a.toggleAttribute('aria-current', a.dataset.route === navRoute) && a.setAttribute('aria-current', 'page');
  view.canvas = null;
  view.rerenderSide = null;
  view.rerenderScreen = null;
  view.select = null;
  view.onWarnings = null;
  view.tools.replaceChildren();
  if (r.startsWith('page/') && PAGES[r.slice(5)]) return pageScreen(r.slice(5));
  if (r === 'site') return formScreen('site');
  if (r === 'tracking') return trackingScreen();
  if (r === 'media') { view.title.textContent = 'Media'; document.title = 'Media · Aringleb CMS'; view.main.className = 'main main--screen'; const box = h('div', {class: 'screen'}); view.main.replaceChildren(box); return renderLibrary(box); }
  if (r === 'history') return historyScreen();
  if (r === 'news') return view.news.articlesScreen();
  if (r === 'news/new') return view.news.articleScreen(null);
  if (/^news\/[a-z0-9-]{1,40}$/.test(r)) return view.news.articleScreen(r.slice(5));
  location.hash = '#/news/new';
}

/* ------------------------------------------------------------ page editor */

function pageScreen(pageId) {
  view.title.textContent = PAGES[pageId].label;
  document.title = `${PAGES[pageId].label} · Aringleb CMS`;
  view.main.className = 'main main--canvas';
  const frame = h('iframe', {class: 'canvas', title: `${PAGES[pageId].label} page, editable`});
  const stage = h('div', {class: 'stage', dataset: {device: 'desktop'}}, h('div', {class: 'device'}, frame));
  const side = h('aside', {class: 'inspector', 'aria-label': 'Selected item'});
  view.main.replaceChildren(stage, side);

  // The page is laid out at a real device width and scaled to fit, so the
  // desktop layout is what you see on desktop, not a squeezed tablet one.
  const WIDTHS = {desktop: 1440, tablet: 820, phone: 390};
  const devices = [['desktop', 'Desktop'], ['tablet', 'Tablet'], ['phone', 'Phone']];
  const fit = () => {
    const device = stage.querySelector('.device');
    const want = WIDTHS[stage.dataset.device];
    const availW = stage.clientWidth - (matchMedia('(max-width: 900px)').matches ? 0 : 32);
    const availH = stage.clientHeight - (matchMedia('(max-width: 900px)').matches ? 0 : 32);
    const w = matchMedia('(max-width: 900px)').matches ? Math.min(want, availW) : want;
    const scale = Math.min(1, availW / w);
    frame.style.width = `${w}px`;
    frame.style.height = `${Math.round(availH / scale)}px`;
    frame.style.transform = scale < 1 ? `scale(${scale})` : '';
    frame.dataset.scale = String(scale);
    frame.contentDocument?.documentElement?.style.setProperty('--cms-scale', String(scale));
    device.style.width = `${Math.round(w * scale)}px`;
    device.style.height = `${availH}px`;
  };
  const devBtns = devices.map(([d, label]) => h('button', {type: 'button', class: 'seg', 'aria-pressed': String(d === 'desktop'), title: label, 'aria-label': `${label} view`, onclick: () => {
    stage.dataset.device = d;
    for (const b of devBtns) b.setAttribute('aria-pressed', String(b === devBtns[devices.findIndex(x => x[0] === d)]));
    fit();
  }}, icon(d)));
  new ResizeObserver(fit).observe(stage);
  const previewBtn = h('button', {type: 'button', class: 'btn btn--ghost btn--sm', 'aria-pressed': 'false', onclick: () => {
    const on = previewBtn.getAttribute('aria-pressed') !== 'true';
    previewBtn.setAttribute('aria-pressed', String(on));
    previewBtn.replaceChildren(icon('eye'), on ? 'Back to editing' : 'Preview');
    canvas.setMode(on ? 'preview' : 'edit');
    document.body.classList.toggle('is-preview', on);
    if (on) select(null);
  }}, icon('eye'), 'Preview');
  const fullBtn = h('a', {class: 'btn btn--ghost btn--sm', href: `/admin/preview.html#${pageId}`, target: '_blank', rel: 'noopener', title: 'Open the draft full screen in a new tab'}, icon('external'), 'Full screen');
  // Always reachable, whatever is selected on the page.
  const seoBtn = h('button', {type: 'button', class: 'btn btn--ghost btn--sm', title: 'Title and description for Google and social media', onclick: () => select({group: {doc: pageId, path: 'seo'}})}, icon('search'), 'SEO');
  view.tools.append(h('div', {class: 'segs', role: 'group', 'aria-label': 'Screen size'}, devBtns), previewBtn, seoBtn, fullBtn);
  document.body.classList.remove('is-preview');

  let selection = null;
  const canvas = createCanvas({
    frame,
    store,
    onSelect: s => select(s),
    onOpenImage: async img => {
      const next = await pickImage({field: img.node, current: getIn(state.docs[img.doc], img.path)});
      if (next === undefined) return;
      store.set(img.doc, img.path, next, {structural: true});
      toast('Image updated.');
    },
  });
  view.canvas = canvas;
  view.select = s => select(s);

  function select(s, focus) {
    selection = s;
    renderSide(focus);
    document.body.classList.toggle('sheet-open', Boolean(s));
  }

  function renderSide(focus) {
    const close = h('button', {type: 'button', class: 'icon-btn sheet-close', 'aria-label': 'Close panel', onclick: () => select(null)}, icon('close'));
    if (!selection) {
      side.replaceChildren(
        h('div', {class: 'side-intro'},
          h('h2', {text: 'Edit by clicking'}),
          h('ul', {class: 'tips'},
            h('li', {}, h('strong', {text: 'Text: '}), 'click it on the page and type. Changes save automatically.'),
            h('li', {}, h('strong', {text: 'Photos: '}), 'click a photo to replace it or change its description.'),
            h('li', {}, h('strong', {text: 'Lists: '}), 'hover an item (a press article, a reel, a menu link) for buttons to add, move or delete.'),
            h('li', {}, h('strong', {text: 'Publish: '}), 'nothing changes on the live website until you press Publish.')),
          h('button', {type: 'button', class: 'btn btn--block', onclick: () => select({group: {doc: pageId, path: 'seo'}})}, icon('search'), 'Search & sharing (Google, social media)'),
          pageId === 'home' ? h('p', {class: 'muted small', text: 'The Burgermeister and The Office cases open from their circles in the Cases section: hover a circle and press “Open case →”.'}) : null));
      return;
    }
    const parts = [close];
    const {item, binding, image, link, group} = selection;
    if (group) {
      const node = fieldAt(group.doc, group.path);
      parts.push(h('h2', {class: 'side-title', text: node.label}), renderNode({doc: group.doc, path: group.path, node, store, label: '', focusPath: focus}));
    } else if (item) {
      const node = fieldAt(item.doc, item.path);
      const list = getIn(state.docs[item.doc], item.path) || [];
      if (!list[item.index]) { selection = null; renderSide(); return; }
      parts.push(h('h2', {class: 'side-title', text: `${node.itemLabel} ${item.index + 1} of ${list.length}`}),
        item.doc !== pageId ? h('p', {class: 'muted small', text: `Shared with the ${DOC_LABEL[item.doc]} ${item.doc === 'site' ? '' : 'page'} — changing it here changes it there too.`}) : null,
        itemTools({doc: item.doc, path: item.path, node, store, i: item.index, count: list.length}));
      for (const [k, child] of Object.entries(node.item)) parts.push(renderNode({doc: item.doc, path: `${item.path}.${item.index}.${k}`, node: child, store, focusPath: focus || (binding && binding.path) || (image && image.path) || (link && link.path)}));
      parts.push(h('button', {type: 'button', class: 'btn btn--ghost btn--add', disabled: list.length >= node.max, onclick: () => store.addItem(item.doc, item.path, item.index + 1)}, icon('plus'), `Add ${node.itemLabel.toLowerCase()} after this one`));
    } else {
      const fields = [binding, image, link].filter(Boolean);
      for (const f of fields) {
        const node = fieldAt(f.doc, f.path);
        if (!node) continue;
        parts.push(renderNode({doc: f.doc, path: f.path, node, store, focusPath: f === binding ? null : focus}));
      }
      const shared = fields.find(f => f.doc !== pageId);
      if (shared) parts.splice(1, 0, h('p', {class: 'muted small', text: shared.doc === 'site' ? 'This is part of the header or footer, shared by every page.' : `Shared with the ${DOC_LABEL[shared.doc]} page.`}));
    }
    side.replaceChildren(...parts.filter(Boolean));
  }
  view.rerenderSide = focus => renderSide(focus);
  renderSide();
  canvas.load(pageId).catch(err => side.replaceChildren(h('p', {class: 'form-msg', text: err.message})));
}

/* ------------------------------------------------------------ form screens */

function formScreen(doc, {intro, extra} = {}) {
  view.title.textContent = DOC_LABEL[doc];
  document.title = `${DOC_LABEL[doc]} · Aringleb CMS`;
  view.main.className = 'main main--screen';
  const box = h('div', {class: 'screen screen--form'});
  const render = () => {
    const y = view.main.scrollTop;
    box.replaceChildren(...[h('div', {class: 'screen-head'}, h('div', {}, h('h1', {text: DOC_LABEL[doc]}), intro ? h('p', {class: 'muted', text: intro}) : null)),
      extra ? extra() : null,
      renderNode({doc, path: '', node: SCHEMA[doc], store, label: ''})].filter(Boolean));
    view.main.scrollTop = y;
  };
  view.rerenderScreen = render;
  view.main.replaceChildren(box);
  render();
  if (doc === 'site') box.prepend(h('p', {class: 'callout', text: 'The menu and footer can also be edited by clicking them on any page.'}));
}

function trackingScreen() {
  const warn = h('div', {class: 'warnings', 'aria-live': 'polite'});
  const paint = list => warn.replaceChildren(...list.map(w => h('p', {class: 'callout callout--warn', text: w})));
  formScreen('tracking', {
    intro: 'Connect Google Tag Manager, Google Analytics 4, Google Ads and the Meta Pixel by pasting their IDs. No code is pasted here: the site adds each tag itself, once, and only after a visitor accepts cookies in the banner.',
    extra: () => {
      paint(trackingWarnings(state.docs.tracking));
      const ids = enabledIds(state.docs.tracking);
      return h('div', {},
        h('div', {class: 'callout'},
          h('strong', {text: 'How consent works. '}),
          'Visitors see a short banner. Nothing is measured until they press Accept; if they decline, or their browser sends a “do not sell or share” signal, no tracking loads at all. They can change their mind with “Cookie settings” in the footer. ',
          Object.keys(ids).length ? `Active now (after publishing): ${Object.keys(ids).map(k => SCHEMA.tracking.fields[k].label).join(', ')}.` : 'No service is active.'),
        warn);
    },
  });
  view.onWarnings = paint;
}

async function historyScreen() {
  view.title.textContent = 'History';
  document.title = 'History · Aringleb CMS';
  view.main.className = 'main main--screen';
  const box = h('div', {class: 'screen'});
  view.main.replaceChildren(box);
  box.append(h('div', {class: 'screen-head'}, h('div', {}, h('h1', {text: 'History'}),
    h('p', {class: 'muted', text: 'Every publication is kept. Restoring copies an earlier version into your drafts so you can check it; the website only changes when you publish again.'}))));
  const relBox = h('ol', {class: 'hist'});
  box.append(h('h2', {class: 'lib-sub', text: 'Publications'}), relBox);
  const docSel = h('select', {class: 'input input--inline', 'aria-label': 'Page'}, DOC_IDS.map(d => h('option', {value: d, text: DOC_LABEL[d]})));
  const revBox = h('ol', {class: 'hist'});
  box.append(h('h2', {class: 'lib-sub'}, 'Saved versions of ', docSel), revBox);

  const {releases} = await api('/api/releases');
  const statusText = {seed: 'Imported', requested: 'Sent to website', failed: 'Website not updated', skipped: 'Development only — website not changed'};
  relBox.replaceChildren(...releases.map((r, i) => h('li', {},
    h('div', {}, h('strong', {text: `#${r.id} ${r.note ? `— ${r.note}` : ''}`}), h('span', {class: 'muted', text: `${relTime(r.created_at)}${r.by ? ` by ${r.by}` : ''} · ${statusText[r.deploy_status] || r.deploy_status}${i === 0 ? ' · current' : ''}`}),
      r.deploy_status === 'failed' && r.deploy_detail ? h('span', {class: 'field-error', text: r.deploy_detail}) : null),
    h('button', {type: 'button', class: 'btn btn--sm', onclick: async () => {
      if (!(await confirmDialog({title: `Restore publication #${r.id}?`, message: 'All pages, articles, settings and tracking go back to how they were in that publication, as drafts. Your current drafts stay in History. The website does not change until you publish.', confirm: 'Restore as draft'}))) return;
      await flushSaves();
      await api(`/api/releases/${r.id}/restore`, {method: 'POST', body: {}});
      await loadDocs();
      toast(`Publication #${r.id} restored to your drafts. Review it, then publish.`);
      updateStatus();
    }}, 'Restore'))));

  const loadRevs = async () => {
    const d = docSel.value;
    const {revisions} = await api(`/api/docs/${d}/revisions`);
    const kind = {save: 'Saved', restore: 'Before a restore', publish: 'Published', seed: 'Imported'};
    revBox.replaceChildren(...(revisions.length ? revisions.map(v => h('li', {},
      h('div', {}, h('strong', {text: kind[v.kind] || v.kind}), h('span', {class: 'muted', text: `${relTime(v.created_at)}${v.by ? ` by ${v.by}` : ''}`})),
      h('button', {type: 'button', class: 'btn btn--sm', onclick: async () => {
        if (!(await confirmDialog({title: 'Restore this version?', message: `${DOC_LABEL[d]} goes back to this version as a draft. The current draft is kept in this list.`, confirm: 'Restore as draft'}))) return;
        await flushSaves();
        await api(`/api/docs/${d}/revisions/${v.id}/restore`, {method: 'POST', body: {}});
        await loadDocs();
        toast('Restored. Review it on the page, then publish.');
        updateStatus();
        loadRevs();
      }}, 'Restore'))) : [h('li', {class: 'muted', text: 'No earlier versions yet.'})]));
  };
  docSel.onchange = loadRevs;
  loadRevs();
}

/* --------------------------------------------------------------- publish */

async function openPublish() {
  await flushSaves();
  if (state.conflict) return;
  const changed = [...state.unpublished];
  const note = h('input', {class: 'input', id: 'pub-note', maxlength: 200, placeholder: 'e.g. New press article, updated hero photo'});
  const problemsBox = h('div', {class: 'problems'});
  const d = dialog({
    title: isDev() ? 'Publish in development' : 'Publish to aringleb.com',
    body: h('div', {},
      isDev() ? h('p', {class: 'callout callout--warn', text: DEV_NOTE}) : null,
      h('p', {class: 'dlg-text', text: isDev() ? 'These changes will be saved as a publication in the development CMS:' : 'These changes will go live:'}),
      h('ul', {class: 'changed-list'}, changed.map(c => h('li', {text: DOC_LABEL[c]}))),
      h('label', {class: 'field-label', for: 'pub-note', text: 'What changed? (optional, shown in History)'}), note,
      problemsBox),
    actions: [
      {label: 'Not yet'},
      {label: 'Publish now', primary: true, onClick: async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Publishing…';
        try {
          const res = await api('/api/publish', {method: 'POST', body: {note: note.value}});
          state.unpublished.clear();
          state.draftOnly = false;
          state.release = res.release;
          updateStatus();
          afterPublish(res.release);
          return true;
        } catch (err) {
          btn.disabled = false;
          btn.textContent = 'Publish now';
          problemsBox.replaceChildren(h('p', {class: 'form-msg', text: err.message}));
          if (err.body?.problems) {
            problemsBox.append(h('ul', {class: 'problem-list'}, err.body.problems.map(p => h('li', {},
              h('button', {type: 'button', class: 'link-btn', onclick: () => { d.close(); goTo(p.doc, p.path); }}, `${DOC_LABEL[p.doc]}: ${p.message}`)))));
          }
          return false;
        }
      }},
    ],
  });
}

function goTo(doc, path) {
  if (doc === 'news') {
    const index = /^articles\.(\d+)/.exec(path)?.[1];
    const key = index != null ? state.docs.news.articles[Number(index)]?._key : null;
    location.hash = key ? `#/news/${key}` : '#/news';
    setTimeout(() => {
      const field = document.querySelector(`[data-path="${CSS.escape(`news:${path}`)}"]`);
      field?.scrollIntoView({block: 'center'});
      field?.querySelector('input, textarea, select, button')?.focus({preventScroll: true});
    }, 300);
    return;
  }
  if (PAGES[doc]) {
    location.hash = `#/page/${doc}`;
    setTimeout(() => {
      view.canvas?.scrollToRef(doc, path);
      const parts = path.split('.');
      const listAt = parts.findIndex((p, i) => /^\d+$/.test(p) && i > 0);
      if (listAt > 0) view.select?.({item: {doc, path: parts.slice(0, listAt).join('.'), index: Number(parts[listAt])}}, path);
      else if (path.startsWith('seo')) view.select?.({group: {doc, path: 'seo'}}, path);
      else view.select?.({binding: {doc, path}}, path);
    }, 700);
  } else {
    location.hash = `#/${doc}`;
    setTimeout(() => document.querySelector(`[data-path="${CSS.escape(`${doc}:${path}`)}"]`)?.scrollIntoView({block: 'center'}), 300);
  }
}

let pollTimer;
function afterPublish(release) {
  const live = release.deployStatus === 'requested';
  const msg = h('p', {class: 'dlg-text'});
  const bar = h('div', {class: 'progress progress--indeterminate'}, h('span'));
  const d = dialog({
    title: live ? 'Publishing…' : release.deployStatus === 'skipped' ? 'Saved in development — website not changed' : 'Saved, but the website was not updated',
    body: h('div', {}, msg, live ? bar : null),
    actions: [{label: 'Close', primary: true}],
  });
  msg.textContent = live ? 'Your changes are saved and the website is being rebuilt. This usually takes one to three minutes. You can keep working.' : release.deployDetail;
  if (!live) return;
  const started = Date.now();
  const tick = async () => {
    try {
      const s = await api('/api/publish/status');
      if (s.isLive) {
        msg.textContent = 'Done. Your changes are live on aringleb.com.';
        bar.remove();
        d.el.querySelector('h2').textContent = 'Published';
        toast('Your changes are live on aringleb.com.', {kind: 'ok'});
        return;
      }
    } catch { /* keep waiting */ }
    if (Date.now() - started > 8 * 60 * 1000) {
      msg.textContent = 'The website is taking longer than usual to update. Your changes are safe; check the site again in a few minutes.';
      bar.remove();
      return;
    }
    pollTimer = setTimeout(tick, 10000);
  };
  clearTimeout(pollTimer);
  pollTimer = setTimeout(tick, 15000);
}

async function pollStatus() {
  updateStatus();
}

/* --------------------------------------------------------------- account */

/* A one-time link (24 h) to create a passkey on another phone or computer.
   Passkeys saved in iCloud Keychain or Google Password Manager usually
   appear on the person's other devices by themselves. */
async function addDevice() {
  let res;
  try { res = await api('/api/auth/invite', {method: 'POST', body: {}}); } catch (err) { toast(err.message, {kind: 'error'}); return; }
  const link = `${location.origin}${location.pathname}#/invite/${res.token}`;
  const field = h('input', {class: 'input input--mono', readonly: true, value: link, 'aria-label': 'Setup link'});
  dialog({
    title: 'Add another device',
    body: h('div', {},
      h('p', {class: 'dlg-text', text: 'Open this link on the other phone or computer (send it to yourself by e-mail or message). It works once, for the next 24 hours.'}),
      field,
      h('p', {class: 'muted small', text: 'If your passkeys sync through iCloud Keychain or Google Password Manager, your other devices may already be able to sign in without this.'})),
    actions: [{label: 'Close'}, {label: 'Copy link', primary: true, onClick: async () => {
      try { await navigator.clipboard.writeText(link); toast('Link copied.', {kind: 'ok'}); } catch { field.select(); }
      return false;
    }}],
  });
}

function changePassword() {
  const cur = h('input', {class: 'input', type: 'password', id: 'pw-cur', autocomplete: 'current-password'});
  const next = h('input', {class: 'input', type: 'password', id: 'pw-new', autocomplete: 'new-password'});
  const again = h('input', {class: 'input', type: 'password', id: 'pw-again', autocomplete: 'new-password'});
  const msg = h('p', {class: 'form-msg', role: 'alert'});
  dialog({
    title: 'Change password',
    body: h('div', {}, h('label', {class: 'field-label', for: 'pw-cur', text: 'Current password'}), cur,
      h('label', {class: 'field-label', for: 'pw-new', text: 'New password (12 or more characters)'}), next,
      h('label', {class: 'field-label', for: 'pw-again', text: 'New password again'}), again, msg),
    actions: [{label: 'Cancel'}, {label: 'Change password', primary: true, onClick: async () => {
      const problem = passwordProblem(next.value, state.user.email) || (next.value !== again.value ? 'The new passwords do not match.' : null);
      if (problem) { msg.textContent = problem; return false; }
      try {
        await api('/api/auth/password', {method: 'POST', body: {current: cur.value, next: next.value}});
        toast('Password changed. Other devices were signed out.', {kind: 'ok'});
        return true;
      } catch (err) { msg.textContent = err.message; return false; }
    }}],
  });
}

async function signOut() {
  await flushSaves();
  try { await api('/api/auth/logout', {method: 'POST', body: {}}); } catch { /* already out */ }
  state.user = null;
  renderLogin();
}

boot();
