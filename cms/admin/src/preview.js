/* Full-screen draft preview: the page exactly as it will be published,
   without editing controls. Opened from the editor in a new tab.
   #press, #home, …: a page.  #article/<key>: an article of the News draft,
   as its own page will look once it is on the website. */
import {api} from './api.js';
import {pageHtml} from './canvas.js';
import {PAGES} from '../../shared/schema.mjs';

const hash = location.hash.slice(1);
const articleKey = /^article\/([a-z0-9-]{1,40})$/.exec(hash)?.[1];
const pageId = articleKey ? 'press' : PAGES[hash] ? hash : 'home';
const msg = document.getElementById('msg');
try {
  const res = await api('/api/docs');
  const docs = Object.fromEntries(Object.entries(res.docs).map(([k, v]) => [k, v.data]));
  const article = articleKey ? docs.news?.articles?.find(a => a._key === articleKey) : null;
  if (articleKey && !article) throw new Error('This article is not in the drafts any more.');
  const html = await pageHtml(pageId, docs, {editor: false, article});
  // A small bar so a draft is never mistaken for the live site.
  const label = article && article.status !== 'live' ? 'Draft preview — this article is not on the website' : 'Draft preview — not published';
  const bar = `<div style="position:fixed;z-index:2147483647;left:50%;bottom:14px;transform:translateX(-50%);padding:8px 14px;border-radius:999px;background:#10291f;color:#fff;font:600 13px system-ui;box-shadow:0 8px 24px rgba(0,0,0,.3)">${label}</div>`;
  document.open();
  document.write(html.replace('</body>', `${bar}</body>`));
  document.close();
  // The module keeps running after document.write: guard links and forms
  // here instead of with an inline script (the CSP allows none).
  document.addEventListener('click', e => {
    const a = e.target.closest?.('a[href]');
    if (a && !a.hasAttribute('data-case-open') && !a.getAttribute('href').startsWith('#')) e.preventDefault();
  }, true);
  document.addEventListener('submit', e => e.preventDefault(), true);
} catch (err) {
  msg.textContent = err.status === 401 ? 'Please sign in to the editor first, then open the preview again.' : err.message;
}
