/* Consent and tracking loader.

   The CMS writes only identifiers into #cms-tracking (validated there and
   again in cms/shared/tracking.mjs). This file is the only code that turns
   them into tags, and it follows one rule: nothing that sets a cookie or
   sends a measurement loads before the visitor says yes.

   - No stored choice → the banner asks. Until then Google's Consent Mode
     defaults are "denied" and no tag script is requested at all.
   - Accept → Consent Mode is granted and each configured tag is added once:
     one gtag.js for GA4 and Google Ads together, GTM once, the Meta Pixel
     once. A tag already on the page is never added a second time.
   - Decline → nothing loads. A browser sending Global Privacy Control is
     treated as having declined until the visitor accepts explicitly.
   - "Cookie settings" in the footer reopens the banner. Withdrawing consent
     reloads the page so tags already running stop.

   Served as-is (public/js), outside the site's bundles: the approved site
   JavaScript stays byte-for-byte what was reviewed, and this file shares no
   scope with it. Its stylesheet is public/css/consent.css. */

(() => {
'use strict';

const KEY = 'ar-consent-v1';
const cfgEl = document.getElementById('cms-tracking');
let cfg = null;
try { cfg = cfgEl ? JSON.parse(cfgEl.textContent) : null; } catch { cfg = null; }

const ID = {
  gtm: /^GTM-[A-Z0-9]{4,10}$/,
  ga4: /^G-[A-Z0-9]{6,12}$/,
  ads: /^AW-[0-9]{6,12}$/,
  meta: /^[0-9]{10,20}$/,
};

function readChoice() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return v && typeof v.granted === 'boolean' ? v : null;
  } catch { return null; }
}

function saveChoice(granted) {
  try { localStorage.setItem(KEY, JSON.stringify({granted, at: new Date().toISOString()})); } catch { /* private mode: ask again next visit */ }
}

function init(config) {
  const ids = Object.fromEntries(Object.entries(ID).map(([k, re]) => [k, re.test(config[k] || '') ? config[k] : '']));
  if (!Object.values(ids).some(Boolean)) return;

  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };
  window.gtag('consent', 'default', {
    ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied',
  });

  const choice = readChoice();
  const gpc = navigator.globalPrivacyControl === true;
  if (choice?.granted) grant(ids);
  else if (!choice && !gpc) showBanner(config.text, ids);

  for (const btn of document.querySelectorAll('[data-consent-open]')) {
    btn.hidden = false;
    btn.addEventListener('click', () => showBanner(config.text, ids, {reopen: true}));
  }
}

function hasScript(srcPart) {
  return [...document.scripts].some(s => (s.src || '').includes(srcPart));
}

function addScript(src) {
  if (hasScript(src)) return;
  const s = document.createElement('script');
  s.async = true;
  s.src = src;
  document.head.appendChild(s);
}

let granted = false;
function grant(ids) {
  if (granted) return;
  granted = true;
  window.gtag('consent', 'update', {
    ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted', analytics_storage: 'granted',
  });
  const gtagIds = [ids.ga4, ids.ads].filter(Boolean);
  if (gtagIds.length) {
    addScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gtagIds[0])}`);
    window.gtag('js', new Date());
    for (const id of gtagIds) window.gtag('config', id);
  }
  if (ids.gtm && !window.google_tag_manager?.[ids.gtm]) {
    window.dataLayer.push({'gtm.start': Date.now(), event: 'gtm.js'});
    addScript(`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(ids.gtm)}`);
  }
  if (ids.meta && !window.fbq) {
    const fbq = function fbq() { fbq.callMethod ? fbq.callMethod.apply(fbq, arguments) : fbq.queue.push(arguments); };
    fbq.push = fbq; fbq.loaded = true; fbq.version = '2.0'; fbq.queue = [];
    window.fbq = fbq; window._fbq = fbq;
    addScript('https://connect.facebook.net/en_US/fbevents.js');
    window.fbq('init', ids.meta);
    window.fbq('track', 'PageView');
  }
}

let banner = null;
function showBanner(text, ids, {reopen = false} = {}) {
  if (banner) { banner.querySelector('button')?.focus(); return; }
  const t = text || {};
  banner = document.createElement('section');
  banner.className = 'consent';
  banner.setAttribute('role', 'dialog');
  banner.setAttribute('aria-labelledby', 'consent-title');
  banner.setAttribute('aria-describedby', 'consent-body');

  const h = document.createElement('p');
  h.className = 'consent-title';
  h.id = 'consent-title';
  h.textContent = t.title || 'Your privacy';
  const p = document.createElement('p');
  p.className = 'consent-body';
  p.id = 'consent-body';
  p.textContent = t.body || '';
  if (t.privacyUrl) {
    const a = document.createElement('a');
    a.href = t.privacyUrl;
    a.textContent = t.privacyLabel || 'Privacy policy';
    p.append(' ', a);
  }
  const actions = document.createElement('div');
  actions.className = 'consent-actions';
  const yes = document.createElement('button');
  yes.type = 'button';
  yes.className = 'btn-solid';
  yes.textContent = t.accept || 'Accept';
  const no = document.createElement('button');
  no.type = 'button';
  no.className = 'btn-outline';
  no.textContent = t.reject || 'Decline';
  actions.append(yes, no);
  banner.append(h, p, actions);
  document.body.appendChild(banner);

  const el = banner;
  const close = () => {
    el.remove();
    if (banner === el) banner = null;
  };
  yes.addEventListener('click', () => { saveChoice(true); close(); grant(ids); });
  no.addEventListener('click', () => {
    const wasGranted = granted;
    saveChoice(false);
    close();
    if (wasGranted) location.reload();
  });
  if (reopen) yes.focus({preventScroll: true});
}

// Start only after every declaration above has run (let/const are not
// usable before their line; calling init earlier left the banner state
// uninitialised).
if (cfg && cfg.v === 1) init(cfg);
})();
