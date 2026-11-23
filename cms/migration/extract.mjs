#!/usr/bin/env node
/* One-time migration: the approved production pages → structured content.

   Input:  cms/migration/production/*.html (snapshot of https://aringleb.com,
           2026-11-23; see README.txt there)
   Output: cms/content/<doc>.json, the seed for the CMS database and the
           fallback the build uses when no CMS is configured.

   Every value is read with an explicit selector from the published markup,
   so nothing is retyped by hand. Hashed build asset names are mapped back to
   the source files in assets/img/, and the script fails if one does not
   exist. Run with --check to compare against the committed JSON instead of
   writing it. */

import {readFile, writeFile, mkdir, access} from 'node:fs/promises';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseHTML} from 'linkedom';
import {readText, readImage} from '../shared/render.mjs';
import {validateDoc} from '../shared/validate.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const snap = name => readFile(resolve(here, 'production', `${name}.html`), 'utf8').then(html => parseHTML(html).document);

const fail = msg => { throw new Error(`Migration: ${msg}`); };
const q = (scope, sel) => scope.querySelector(sel) || fail(`missing ${sel}`);
const qa = (scope, sel) => [...scope.querySelectorAll(sel)];
const txt = (scope, sel) => readText(q(scope, sel)).replace(/\s+/g, m => (m.includes(' ') ? m : ' ')).trim();
const rich = (scope, sel) => trimRich(readText(typeof sel === 'string' ? q(scope, sel) : sel, {rich: true}));
const attr = (scope, sel, name) => q(scope, sel).getAttribute(name) || '';
const slug = s => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'item';

function trimRich(spans) {
  // Source formatting newlines/indentation inside an element are not content.
  const out = spans.map(s => ({...s, text: s.text.replace(/[ \t]*\n[ \t]*/g, m => (m.includes('\n') ? '\n' : m))}));
  if (out[0]) out[0].text = out[0].text.replace(/^\s+/, '');
  if (out.at(-1)) out.at(-1).text = out.at(-1).text.replace(/\s+$/, '');
  return out.filter(s => s.text);
}

function keyed(items, keyOf) {
  const seen = new Set();
  return items.map((item, i) => {
    let k = slug(keyOf ? keyOf(item, i) : `item-${i + 1}`);
    while (seen.has(k)) k = `${k}-${i + 1}`.slice(0, 40);
    seen.add(k);
    return {_key: k, ...item};
  });
}

async function sourceAsset(url) {
  // /assets/hero-ringleb-1400-CLYf8rwI.webp → /assets/img/hero-ringleb-1400.webp
  if (!url) return url;
  const clean = url.replace(/^\/?assets\//, '');
  if (url.startsWith('/assets/video/') || url.startsWith('/assets/img/')) return url;
  const m = /^(.+)-[A-Za-z0-9_-]{8}\.(webp|avif|jpg|jpeg|png)$/.exec(clean);
  const file = m ? `${m[1]}.${m[2]}` : clean;
  const path = `/assets/img/${file}`;
  await access(resolve(root, `.${path}`)).catch(() => fail(`asset ${url} has no source file ${path}`));
  return path;
}

async function image(scope, sel) {
  const img = typeof sel === 'string' ? q(scope, sel) : sel;
  const v = readImage(img);
  v.src = await sourceAsset(v.src);
  if (v.srcset) v.srcset = await Promise.all(v.srcset.map(async ([u, w]) => [await sourceAsset(u), w]));
  if (v.avif) v.avif = await Promise.all(v.avif.map(async ([u, w]) => [await sourceAsset(u), w]));
  return v;
}

async function seo(doc) {
  const og = attr(doc, 'meta[property="og:image"]', 'content');
  return {
    title: readText(q(doc, 'title')).trim(),
    description: attr(doc, 'meta[name="description"]', 'content'),
    ogTitle: attr(doc, 'meta[property="og:title"]', 'content'),
    ogDescription: attr(doc, 'meta[property="og:description"]', 'content'),
    ogImage: og ? {src: await sourceAsset(og.startsWith('/') ? og : `/${og}`), alt: ''} : null,
  };
}

const link = a => ({label: readText(a).trim(), url: absolute(a.getAttribute('href'))});
// Home links are page-relative ("press/", "#about"); content stores the
// site-absolute form, the renderer gives the home page its spelling back.
function absolute(href) {
  if (!href) return '';
  if (/^[a-z]+:/i.test(href) || href.startsWith('/')) return href;
  if (href.startsWith('#')) return `/${href}`;
  return `/${href}`;
}

function ctaFrom(a) {
  // The label sits either directly in the link or in its only <span>; the
  // arrow span is decoration and not part of the label.
  const clone = a.cloneNode(true);
  for (const arr of clone.querySelectorAll('.arr,[aria-hidden="true"]')) arr.remove();
  return {label: readText(clone).replace(/[\s ]*[↗→]\s*$/, '').trim(), url: absolute(a.getAttribute('href'))};
}

async function pressItem(article) {
  const img = article.querySelector('.press-media img');
  const a = article.querySelector('a.press-cta');
  return {
    badge: txt(article, '.press-badge'),
    publication: txt(article, '.press-pub'),
    description: txt(article, '.press-desc'),
    image: img ? await image(article, img) : null,
    plate: img ? [] : rich(article, '.press-plate span'),
    url: a ? a.getAttribute('href') : '',
    ctaLabel: a ? ctaFrom(a).label : 'Read the article',
    staticLabel: article.querySelector('.press-static') ? txt(article, '.press-static') : '',
  };
}

async function reels(doc) {
  return keyed(await Promise.all(qa(doc, '[data-social-item]').map(async li => ({
    title: txt(li, '.reel-t'),
    subtitle: txt(li, '.reel-s'),
    url: attr(li, '.reel-cta', 'href'),
    cover: await image(li, '.reel-media img'),
    video: {src: attr(li, '[data-social-media]', 'data-video-src')},
  }))), r => r.title);
}

export async function extract() {
  const home = await snap('index');
  const press = await snap('press');
  const insights = await snap('insights');
  const opp = await snap('opportunities');
  const contact = await snap('contact');

  const bm = q(home, '#burgermeister');
  const to = q(home, '#the-office');

  const docs = {
    home: {
      seo: await seo(home),
      preloader: {word: txt(home, '.preloader-word')},
      hero: {
        headline1: rich(home, '.headline .line:nth-child(1) .line-in'),
        headline2: rich(home, '.headline .line:nth-child(2) .line-in'),
        name: txt(home, '.hero-name'),
        image: await image(home, '.hero-shot img'),
        cta: {label: ctaFrom(q(home, '.hero-cta .cta-label')).label, url: absolute(attr(home, '.hero-cta', 'href'))},
      },
      career: keyed(qa(home, '.proof-track:not(.proof-track--dup) li').map(li => ({text: readText(li).trim()})), c => c.text),
      about: {
        kicker: txt(home, '#about .sec-kicker'),
        title: rich(home, '#about-title'),
        image: await image(home, '.about-shot img'),
        paragraphs: keyed(qa(home, '.about-body .body-p').map(p => ({text: rich(home, p)}))),
        cta: ctaFrom(q(home, '.about-act a')),
      },
      quote: {text: txt(home, '.quote-tx'), by: txt(home, '.quote-by')},
      cases: {
        kicker: txt(home, '#cases .sec-kicker'),
        title: rich(home, '#cases-title'),
        lede: txt(home, '.cases-lede'),
        marks: keyed(qa(home, '.case-marks > li').map(li => ({
          name: rich(li, '.cm-word'),
          place: readText(q(li, '.cm-place')).trim(),
          opens: li.querySelector('[data-case-open]')?.getAttribute('data-case-open') || '',
        })), m => m.name.map(s => s.text).join(' ')),
      },
      burgermeister: {
        word: txt(bm, '.case-word'),
        kicker: txt(bm, '.sec-kicker'),
        titleMain: txt(bm, '.case-title-main'),
        titleEm: txt(bm, '.case-title em'),
        leadImage: await image(bm, '.case-shot--lead img'),
        paragraphs: keyed(qa(bm, '.case-copy .body-p').map(p => ({text: rich(bm, p)}))),
        wideImage: await image(bm, '.case-shot--wide img'),
        tallImage: await image(bm, '.case-shot--tall img'),
        stats: keyed(qa(bm, '.case-stats > div').map(d => ({label: txt(d, 'dt'), value: txt(d, 'dd')})), s => s.label),
        awardsTitle: txt(bm, '.case-aw-title'),
        awards: keyed(qa(bm, '.case-aw-list li').map(li => ({text: readText(li).trim()})), a => a.text),
        cta: bm.querySelector('.case-awards a') ? ctaFrom(q(bm, '.case-awards a')) : {label: '', url: ''},
      },
      theOffice: {
        kicker: txt(to, '.sec-kicker'),
        title: rich(to, '.case-title'),
        leadImage: await image(to, '.case-shot--lead img'),
        paragraphs: keyed(qa(to, '.case-copy .body-p').map(p => ({text: rich(to, p)}))),
        wideImage: await image(to, '.case-shot--wide img'),
      },
      social: {
        kicker: txt(home, '#social .sec-kicker'),
        title: rich(home, '#social-title'),
        cta: ctaFrom(q(home, '.home-social-head .btn-outline')),
      },
    },
    press: {
      seo: await seo(press),
      header: {kicker: txt(press, '.page-open .page-kicker'), title: rich(press, '.page-title')},
      coverageKicker: txt(press, '.press-open .page-kicker'),
      lead: keyed(await Promise.all(qa(press, '.press-index--lead .press-item').map(pressItem)), p => p.publication),
      moreLabel: txt(press, '.press-sub-label'),
      more: keyed(await Promise.all(qa(press, '.press-index--more .press-item').map(pressItem)), p => p.publication),
      blog: {kicker: txt(press, '#blog .page-kicker'), title: txt(press, '#blog-heading'), empty: txt(press, '.article-empty')},
      back: ctaFrom(q(press, '.page-back a')),
    },
    insights: {
      seo: await seo(insights),
      header: {
        kicker: txt(insights, '.page-open .page-kicker'),
        title: rich(insights, '.page-title'),
        dek: txt(insights, '.page-open-dek'),
        follow: ctaFrom(q(insights, '.page-open-side .btn-outline')),
      },
      reels: await reels(insights),
      reelCtaLabel: readText(q(insights, '.reel-cta').cloneNode(true)).replace(/s*↗s*$/, '').trim(),
      back: ctaFrom(q(insights, '.page-back a')),
    },
    opportunities: {
      seo: await seo(opp),
      header: {kicker: txt(opp, '.page-open .page-kicker'), title: rich(opp, '.page-title'), dek: rich(opp, '.page-open-dek')},
      ...Object.fromEntries(['problem', 'risk', 'solution'].map((k, i) => {
        const card = qa(opp, '.diag-card')[i] || fail(`diag card ${i}`);
        return [k, {kicker: txt(card, '.diag-k'), title: txt(card, '.diag-h'), body: txt(card, '.diag-p')}];
      })),
      turn: {title: rich(opp, '#turn-title'), paragraphs: keyed(qa(opp, '.diag-turn-p').map(p => ({text: readText(p).trim()})))},
      routes: qa(opp, '.route:not(.route--note)').map(sec => ({
        _key: (sec.getAttribute('aria-labelledby') || '').replace(/-title$/, ''),
        code: txt(sec, '.route-code'),
        kind: txt(sec, '.route-kind'),
        title: txt(sec, '.route-title'),
        body: txt(sec, '.body-p'),
        cta: ctaFrom(q(sec, '.route-body a')),
      })),
      note: {title: txt(opp, '.route--note .route-title'), body: txt(opp, '.route--note .body-p')},
    },
    contact: {
      seo: await seo(contact),
      header: {kicker: txt(contact, '.page-open .page-kicker'), title: rich(contact, '.page-title'), dek: txt(contact, '.page-open-dek')},
      email: readText(q(contact, '.contact-marks a[href^="mailto:"]')).replace('Email: ', '').trim(),
      location: readText(q(contact, '.contact-marks li:nth-child(2) > span:last-child')).replace('Location: ', '').trim(),
      form: {
        firstName: txt(contact, 'label[for="f-first"]'),
        firstNamePlaceholder: attr(contact, '#f-first', 'placeholder'),
        lastName: txt(contact, 'label[for="f-last"]'),
        lastNamePlaceholder: attr(contact, '#f-last', 'placeholder'),
        email: txt(contact, 'label[for="f-email"]'),
        emailPlaceholder: attr(contact, '#f-email', 'placeholder'),
        reason: txt(contact, 'label[for="f-reason"]'),
        reasonPlaceholder: txt(contact, '#f-reason option[value=""]'),
        reasons: keyed(qa(contact, '#f-reason option:not([value=""])').map(o => ({text: readText(o).trim()})), r => r.text),
        message: txt(contact, 'label[for="f-msg"]'),
        messagePlaceholder: attr(contact, '#f-msg', 'placeholder'),
        submit: readText(q(contact, '.form-btn').cloneNode(true)).replace(/[\s ]*→\s*$/, '').trim(),
      },
    },
    site: {
      social: Object.fromEntries(['instagram', 'twitter', 'facebook', 'youtube'].map(k => {
        const a = press.querySelector(`.social-row--head a [href="#i-${k}"]`)?.closest('a');
        return [k, a ? a.getAttribute('href') : ''];
      })),
      skipLink: txt(press, '.skip-link'),
      nav: keyed(qa(press, '.site-nav a').map(link), l => l.label),
      navCta: link(q(press, '#nav-talk')),
      footer: {
        name: txt(press, '.footer-name'),
        line: txt(press, '.footer-line'),
        navTitle: txt(press, '.footer-col:nth-of-type(1) .footer-ch'),
        navLinks: keyed(qa(press, '.footer-col')[0].querySelectorAll('a').length ? [...qa(press, '.footer-col')[0].querySelectorAll('a')].map(link) : [], l => l.label),
        oppTitle: txt(qa(press, '.footer-col')[1], '.footer-ch'),
        oppLinks: keyed([...qa(press, '.footer-col')[1].querySelectorAll('a')].map(link), l => l.label),
        copyright: readText(q(press, '.footer-base > span')).trim(),
        sign: txt(press, '.footer-sign'),
        cookieSettings: 'Cookie settings',
      },
    },
    tracking: {
      consent: {
        title: 'Your privacy',
        body: 'We use cookies to measure visits and the results of our advertising. They only load if you accept. You can change your choice at any time under “Cookie settings” at the bottom of every page.',
        accept: 'Accept',
        reject: 'Decline',
        privacyUrl: '',
        privacyLabel: 'Privacy policy',
      },
      gtm: {enabled: false, id: ''},
      ga4: {enabled: false, id: ''},
      // Found hard-coded in every production page on 2026-11-23, loading
      // before any consent. Preserved here, now behind the consent banner.
      googleAds: {enabled: true, id: 'AW-18511490026'},
      metaPixel: {enabled: false, id: ''},
    },
  };

  // The production snapshot must yield publishable content on its own.
  for (const [id, data] of Object.entries(docs)) {
    const {value, errors} = validateDoc(id, data, {mode: 'publish'});
    if (errors.length) fail(`${id} does not validate:\n${errors.map(e => `  ${e.path}: ${e.message}`).join('\n')}`);
    docs[id] = value;
  }
  // Same Google Ads tag on every page? Then one setting covers them all.
  for (const name of ['index', 'press', 'insights', 'opportunities', 'contact', 'cases']) {
    const html = await readFile(resolve(here, 'production', `${name}.html`), 'utf8');
    const ids = [...html.matchAll(/gtag\/js\?id=([A-Z0-9-]+)/g)].map(m => m[1]);
    if (ids.join() !== 'AW-18511490026') fail(`unexpected tracking tags on ${name}: ${ids.join(', ') || 'none'}`);
  }
  return docs;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const docs = await extract();
  const outDir = resolve(root, 'cms/content');
  await mkdir(outDir, {recursive: true});
  let changed = 0;
  for (const [id, data] of Object.entries(docs)) {
    const file = resolve(outDir, `${id}.json`);
    const json = `${JSON.stringify(data, null, 2)}\n`;
    const old = await readFile(file, 'utf8').catch(() => null);
    if (old === json) continue;
    changed++;
    if (process.argv.includes('--check')) console.error(`differs: cms/content/${id}.json`);
    else await writeFile(file, json);
  }
  if (process.argv.includes('--check') && changed) process.exit(1);
  console.log(process.argv.includes('--check') ? 'Migration output matches the committed content.' : `Wrote ${Object.keys(docs).length} documents (${changed} changed) to cms/content/.`);
}
