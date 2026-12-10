/* News articles, shared by the Worker (publish), the site build and the
   editor (list, preview).

   An article is an item of the "news" document (cms/shared/schema.mjs). It
   reaches the website only when it is marked "On the website" (status
   "live") and the site is published. What is published is the public
   projection below: never a draft, never the Instagram caption or video
   (the AI's source material), so neither leaves the CMS through the public
   release endpoint nor gets copied into the Netlify deploy.

   Pages: /press/<slug>/ (the article) and the list in the Blog section of
   /press/ (#blog). The page is the built Press page with its <main>
   replaced, so the header, footer, fonts, CSS and scripts are the site's
   own; nothing here writes HTML from strings: text goes in as text nodes. */

import {safeUrl, writeText, writeImage} from './render.mjs';

export const ARTICLE_BASE = '/press/';
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const articlePath = article => `${ARTICLE_BASE}${article.slug}/`;

/* A real calendar day: 2024-02-29 yes, 2026-02-29 and 2026-04-31 no.
   Arithmetic rather than a Date round trip (ten times cheaper; it runs for
   every article on every News autosave). */
export function isIsoDate(v) {
  const m = typeof v === 'string' && ISO_DATE.exec(v);
  if (!m) return false;
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
  return day <= days;
}

export const todayIso = (now = new Date()) => now.toISOString().slice(0, 10);

/* The link of one Instagram post or Reel; profiles, stories and other
   sites are refused. */
export function isInstagramPost(value) {
  try {
    const u = new URL(String(value || '').trim());
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    if (!['instagram.com', 'www.instagram.com'].includes(u.hostname)) return false;
    return /^\/(?:[A-Za-z0-9_.]{1,30}\/)?(?:p|reel|reels|tv)\/[A-Za-z0-9_-]{5,64}\/?$/.test(u.pathname);
  } catch {
    return false;
  }
}

/* "Miami’s Marine Stadium: a 34-year landmark" → "miamis-marine-stadium-a-34-year-landmark" */
export function slugify(title, max = 80) {
  const base = String(title || '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[’'`]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (base.length <= max) return base;
  const cut = base.slice(0, max);
  return (cut.includes('-') ? cut.slice(0, cut.lastIndexOf('-')) : cut).replace(/-+$/, '');
}

/* An address no other article uses: "title", then "title-2", … */
export function uniqueSlug(slug, articles, ownKey) {
  const taken = new Set(articles.filter(a => a._key !== ownKey).map(a => a.slug).filter(Boolean));
  if (!taken.has(slug)) return slug;
  for (let n = 2; ; n++) {
    const next = `${slug.slice(0, 76)}-${n}`;
    if (!taken.has(next)) return next;
  }
}

const isLive = a => a && a.status === 'live' && a.title && SLUG.test(a.slug || '');

/* Articles on the website, newest first. */
export function liveArticles(news) {
  const list = Array.isArray(news?.articles) ? news.articles.filter(isLive) : [];
  return list.slice().sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.title.localeCompare(b.title));
}

/* The news document as the website may see it. Applied when a release is
   frozen (Worker) and again by the build, so a draft can never be shown. */
export function publicNews(news) {
  return {
    articles: liveArticles(news).map(a => ({
      _key: a._key,
      status: 'live',
      title: a.title,
      slug: a.slug,
      date: a.date,
      summary: a.summary,
      body: a.body,
      cover: a.cover,
      source: {url: a.source?.url || '', caption: '', video: null},
    })),
  };
}

/* What the website shows of News, as one string: equal strings, same website.
   It holds the fields publicNews keeps (a test checks the two agree), joined
   rather than serialized, because the Worker computes it on every News
   autosave within its 10 ms of CPU. Validated text has no control
   characters, so U+0001 and U+0002 cannot be confused with content. */
const FIELD = '\u0001';
const ITEM = '\u0002';
export function newsFingerprint(news) {
  return liveArticles(news)
    .map(a => [a._key, a.title, a.slug, a.date, a.summary, a.body, JSON.stringify(a.cover ?? null), a.source?.url || ''].join(FIELD))
    .join(ITEM);
}

export function paragraphs(body) {
  return String(body || '').split(/\n\s*\n/).map(p => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
}

export function dateLabel(iso) {
  if (!isIsoDate(iso)) return '';
  return new Intl.DateTimeFormat('en-US', {year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC'}).format(new Date(`${iso}T00:00:00Z`));
}

/* ------------------------------------------------------------ the page */

function el(document, tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) n.setAttribute(k, v === true ? '' : String(v));
  for (const c of children) if (c != null && c !== false) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  return n;
}

function meta(head, attr, key, content) {
  let m = head.querySelector(`meta[${attr}="${key}"]`);
  if (!content) { m?.remove(); return; }
  if (!m) {
    m = head.ownerDocument.createElement('meta');
    m.setAttribute(attr, key);
    head.appendChild(m);
  }
  m.setAttribute('content', content);
}

const largest = img => (Array.isArray(img?.srcset) && img.srcset.length ? img.srcset[img.srcset.length - 1][0] : img?.src) || '';

function coverImage(document, cover, {sizes, loading}) {
  const img = el(document, 'img', {sizes});
  writeImage(img, cover, {});
  if (loading === 'eager') img.setAttribute('fetchpriority', 'high');
  else img.setAttribute('loading', 'lazy');
  return img;
}

function card(document, item) {
  const copy = el(document, 'span', {class: 'article-entry-copy'},
    el(document, 'span', {class: 'article-meta'}, el(document, 'time', {datetime: item.date}, dateLabel(item.date))),
    el(document, 'h3', {}, item.title),
    item.summary ? el(document, 'span', {class: 'article-excerpt'}, item.summary) : null,
    el(document, 'span', {class: 'article-read'}, 'Read article →'));
  const cover = item.cover?.src ? el(document, 'span', {class: 'article-entry-cover'}, coverImage(document, item.cover, {sizes: '(max-width: 700px) 92vw, 30vw'})) : null;
  return el(document, 'li', {class: 'article-entry'}, el(document, 'a', {class: 'article-entry-link', href: articlePath(item)}, cover, copy));
}

/* Turn a parsed Press page (the site build, or the editor's template already
   rendered with the draft) into the page of one article, in place.
   {article, articles: other live articles (related), press: the Press
   document (labels), site: Site Settings, origin, escapeRcdata (linkedom)} */
export function renderArticlePage(document, {article, articles = [], press = {}, site = {}, origin = 'https://aringleb.com', escapeRcdata = false}) {
  const head = document.head;
  const canonical = `${origin}${articlePath(article)}`;
  const name = site?.footer?.name || 'Alexander Ringleb';
  const title = document.querySelector('title') || head.appendChild(document.createElement('title'));
  writeText(title, `${article.title} · ${name}`, {escapeRcdata});
  meta(head, 'name', 'description', article.summary);
  meta(head, 'property', 'og:type', 'article');
  meta(head, 'property', 'og:title', article.title);
  meta(head, 'property', 'og:description', article.summary);
  meta(head, 'property', 'og:url', canonical);
  const image = largest(article.cover);
  meta(head, 'property', 'og:image', image && safeUrl(image) ? (image.startsWith('/') ? `${origin}${image}` : image) : '');
  let link = head.querySelector('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    head.appendChild(link);
  }
  link.setAttribute('href', canonical);
  const ld = document.createElement('script');
  ld.setAttribute('type', 'application/ld+json');
  ld.textContent = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'NewsArticle', headline: article.title, description: article.summary || undefined,
    image: image ? [image.startsWith('/') ? `${origin}${image}` : image] : undefined, datePublished: article.date || undefined,
    author: {'@type': 'Person', name}, mainEntityOfPage: canonical,
  }).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  head.appendChild(ld);

  const kicker = press?.blog?.kicker || 'Blog';
  const source = safeUrl(article.source?.url || '') && isInstagramPost(article.source.url) ? article.source.url : null;
  const body = el(document, 'div', {class: 'article-body'}, ...paragraphs(article.body).map(p => el(document, 'p', {}, p)));
  const related = articles.filter(a => a._key !== article._key).slice(0, 3);
  const main = document.querySelector('main') || document.body.appendChild(document.createElement('main'));
  main.setAttribute('id', 'page-main');
  main.setAttribute('tabindex', '-1');
  main.replaceChildren(
    el(document, 'article', {class: 'editorial-article wrap'},
      el(document, 'header', {class: 'article-open'},
        el(document, 'a', {class: 'link-arrow', href: '/press/#blog', 'data-safe-back': true}, `← Back to ${kicker}`),
        el(document, 'p', {class: 'page-kicker'}, kicker),
        el(document, 'h1', {}, article.title),
        article.summary ? el(document, 'p', {class: 'article-lede'}, article.summary) : null,
        isIsoDate(article.date) ? el(document, 'p', {class: 'article-meta'}, el(document, 'time', {datetime: article.date}, dateLabel(article.date))) : null),
      article.cover?.src ? el(document, 'figure', {class: 'article-cover'}, coverImage(document, article.cover, {sizes: '(max-width: 1100px) 100vw, 1100px', loading: 'eager'})) : null,
      body,
      el(document, 'footer', {class: 'article-end'},
        source ? el(document, 'p', {}, el(document, 'a', {href: source, target: '_blank', rel: 'noopener noreferrer'}, 'Original post on Instagram ↗')) : null,
        el(document, 'p', {}, el(document, 'a', {href: '/press/#blog'}, 'More articles →')))),
    related.length ? el(document, 'section', {class: 'related-articles wrap', 'aria-labelledby': 'related-heading'},
      el(document, 'p', {class: 'page-kicker'}, 'Continue reading'),
      el(document, 'h2', {id: 'related-heading'}, 'More articles'),
      el(document, 'ol', {class: 'related-list'}, ...related.map(a => card(document, a)))) : null);
  return document;
}

/* The list in the Blog section of /press/ (#blog). With no article on the
   website the section is left exactly as it was, so the page is unchanged.
   In the editor the "no articles" line stays editable, only hidden. */
export function renderListing(document, news, {editor = false} = {}) {
  const items = liveArticles(news);
  const wrap = document.querySelector('#blog .wrap');
  if (!wrap || !items.length) return document;
  const empty = wrap.querySelector('.article-empty');
  if (empty && editor) empty.setAttribute('data-cms-hidden', '');
  else empty?.remove();
  wrap.appendChild(el(document, 'ol', {class: 'article-index'}, ...items.map(a => card(document, a))));
  return document;
}

export function renderSitemapPaths(news) {
  return liveArticles(news).map(articlePath);
}
