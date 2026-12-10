/* Content model for aringleb.com.

   One document per page plus two global documents. Every field the client
   can edit is declared here once; the editor (labels, limits, which marks a
   rich text allows), the API (validation on every save and publish) and the
   build (validation before rendering) all read this file.

   Field types
     text   plain string                      {max, multiline}
     rich   inline text: strong / em / breaks {marks, breaks, max}
     url    link target                       {kinds: internal|external|mailto|tel}
     image  {src, alt, width, height, srcset?, avif?, asset?}   {widths, ratio, decorative}
     video  {src}                             (MP4)
     toggle boolean
     select one of {options}
     trackingId  string matching {pattern}
     group  {fields}
     list   array of items {item, min, max, itemLabel}
   {when: 'field' | '!field'} makes a field required only when a sibling
   field is filled (or empty), e.g. the plate name when there is no image.
   Lists carry a stable `_key` per item so the editor, history and the
   rendered ids (aria-labelledby) never depend on position. */

const text = (label, o = {}) => ({type: 'text', label, max: 300, ...o});
const rich = (label, o = {}) => ({type: 'rich', label, marks: ['em', 'strong'], breaks: false, max: 1200, ...o});
const url = (label, o = {}) => ({type: 'url', label, ...o});
const image = (label, o = {}) => ({type: 'image', label, widths: [800, 1400, 2000], ...o});
const video = (label, o = {}) => ({type: 'video', label, ...o});
const toggle = (label, o = {}) => ({type: 'toggle', label, ...o});
const select = (label, options, o = {}) => ({type: 'select', label, options, ...o});
const trackingId = (label, pattern, example, o = {}) => ({type: 'trackingId', label, pattern, example, ...o});
const group = (label, fields, o = {}) => ({type: 'group', label, fields, ...o});
const list = (label, itemLabel, item, o = {}) => ({type: 'list', label, itemLabel, item, min: 0, max: 24, ...o});

const seo = (o = {}) => group('Search & sharing', {
  title: text('Browser tab & Google title', {max: 90, hint: 'About 50–60 characters reads best in Google.'}),
  description: text('Google description', {max: 320, multiline: true, hint: 'About 150 characters; Google may cut longer text.'}),
  ogTitle: text('Title when shared on social media', {max: 120}),
  ogDescription: text('Description when shared on social media', {max: 240, multiline: true}),
  ogImage: image('Image when shared on social media', {widths: [1200], optional: true, ratio: 1.91, decorative: true}),
  ...o,
}, {panel: true});

const ctaFields = (labelDefault = 'Button') => ({
  label: text(`${labelDefault} text`, {max: 40}),
  url: url(`${labelDefault} link`),
});

const pressItem = {
  badge: text('Label above the outlet (e.g. Feature)', {max: 40}),
  publication: text('Outlet name', {max: 80}),
  description: text('Description', {max: 400, multiline: true}),
  image: image('Logo or photo', {widths: [420, 840], optional: true, ratio: 1, hint: 'Square works best. Leave empty to show the outlet name as a plate.'}),
  plate: rich('Name shown on the plate (when there is no image)', {marks: [], breaks: true, max: 60, when: '!image'}),
  url: url('Link to the article', {optional: true, kinds: ['external'], hint: 'Leave empty for print coverage; the label below is shown instead.'}),
  ctaLabel: text('Link text', {max: 40, when: 'url'}),
  staticLabel: text('Label when there is no link', {max: 40, when: '!url'}),
};

const reel = {
  title: text('Title', {max: 60}),
  subtitle: text('Subtitle', {max: 80}),
  url: url('Instagram link', {kinds: ['external']}),
  cover: image('Cover image', {widths: [640], ratio: 640 / 1136, decorative: true, hint: 'Vertical 9:16, like the Reel itself.'}),
  video: video('Video (MP4)', {optional: true}),
};

const link = {label: text('Text', {max: 60}), url: url('Link')};

/* A News article. Drafts live in the CMS only: publishing sends just the
   articles marked "On the website", and of those only what the website
   shows (cms/shared/news.mjs, publicNews). The Instagram source (link,
   caption, video) is the material the AI drafts from; the website shows the
   link as "Original post on Instagram", never the caption or the video. */
export const ARTICLE_STATUS = [
  {value: 'draft', label: 'Draft (not on the website)'},
  {value: 'live', label: 'On the website'},
];

const article = {
  status: select('Status', ARTICLE_STATUS),
  title: text('Title', {max: 140}),
  slug: text('Web address', {max: 80, format: 'slug', hint: 'The end of the article’s address, aringleb.com/press/…/. Lowercase letters, numbers and hyphens.'}),
  date: text('Date', {max: 10, format: 'date'}),
  summary: text('Summary', {max: 300, multiline: true, hint: 'One or two sentences, shown under the title and in the list of articles.'}),
  body: text('Article text', {max: 10000, multiline: true, hint: 'Leave an empty line between paragraphs.'}),
  cover: image('Cover photo', {widths: [720, 1400], ratio: 16 / 9, hint: 'Shown at the top of the article and in the list of articles.'}),
  source: group('Instagram post', {
    url: url('Link to the Instagram post', {optional: true, kinds: ['external'], format: 'instagram'}),
    caption: text('Caption', {max: 2200, multiline: true, optional: true}),
    video: video('Video (MP4)', {optional: true}),
  }),
};

/* Articles stay in one document so drafts, autosave, History and Publish
   work exactly as for the pages. The cap keeps that document well inside
   the Workers Free CPU limit on every autosave (cms/README.md, "News"). */
export const MAX_ARTICLES = 40;

export const PAGES = {
  home: {label: 'Home', path: '/', template: 'index.html'},
  press: {label: 'Press', path: '/press/', template: 'press/index.html'},
  insights: {label: 'Insights', path: '/insights/', template: 'insights/index.html'},
  opportunities: {label: 'Opportunities', path: '/opportunities/', template: 'opportunities/index.html'},
  contact: {label: 'Contact', path: '/contact/', template: 'contact/index.html'},
};

export const DOC_IDS = [...Object.keys(PAGES), 'site', 'tracking', 'news'];

export const SCHEMA = {
  home: group('Home', {
    seo: seo(),
    preloader: group('Opening animation', {word: text('Word shown while the page opens', {max: 20})}),
    hero: group('Hero', {
      headline1: rich('Headline, first line', {marks: ['em'], max: 60}),
      headline2: rich('Headline, second line', {marks: ['em'], max: 60}),
      name: text('Name under the photo', {max: 40}),
      image: image('Hero photograph', {widths: [800, 1400, 2200], ratio: 1}),
      cta: group('Button', ctaFields()),
    }),
    career: list('Career highlights (scrolling strip)', 'Highlight', {text: text('Place, city', {max: 60})}, {min: 1, max: 16}),
    about: group('About', {
      kicker: text('Small label', {max: 30}),
      title: rich('Title', {marks: ['em'], max: 120}),
      image: image('Photograph', {widths: [800, 1400, 2000], ratio: 2 / 3}),
      paragraphs: list('Biography', 'Paragraph', {text: rich('Paragraph', {marks: ['strong', 'em'], max: 900})}, {min: 1, max: 8}),
      cta: group('Button', ctaFields()),
    }),
    quote: group('Quote', {
      text: text('Quote', {max: 200, multiline: true}),
      by: text('Attribution', {max: 60}),
    }),
    cases: group('Cases', {
      kicker: text('Small label', {max: 30}),
      title: rich('Title', {marks: ['em'], max: 120}),
      lede: text('Introduction', {max: 400, multiline: true}),
      marks: list('The houses', 'House', {
        name: rich('Name in the circle', {marks: [], breaks: true, max: 40}),
        place: text('Location', {max: 60}),
        opens: select('Opens a full case', [
          {value: '', label: 'No (name only)'},
          {value: 'burgermeister', label: 'Burgermeister case'},
          {value: 'the-office', label: 'The Office case'},
        ]),
      }, {min: 1, max: 6}),
    }),
    burgermeister: group('Burgermeister case', {
      word: text('Large background word', {max: 20}),
      kicker: text('Small label', {max: 60}),
      titleMain: text('Title', {max: 80}),
      titleEm: text('Title, second part (italic)', {max: 120}),
      leadImage: image('Main photograph', {widths: [800, 1400, 2000], ratio: 1400 / 1916}),
      paragraphs: list('Story', 'Paragraph', {text: rich('Paragraph', {marks: ['strong', 'em'], max: 900})}, {min: 1, max: 6}),
      wideImage: image('Wide photograph', {widths: [700, 1200], ratio: 1200 / 1010}),
      tallImage: image('Tall photograph', {widths: [600, 900], ratio: 900 / 1241}),
      stats: list('Figures', 'Figure', {label: text('Label', {max: 30}), value: text('Value', {max: 12})}, {min: 0, max: 4}),
      awardsTitle: text('Recognition title', {max: 40}),
      awards: list('Recognition', 'Item', {text: text('Item', {max: 60})}, {min: 0, max: 16}),
      cta: group('Website button', {...ctaFields('Button'), url: url('Button link', {optional: true, kinds: ['external']})}),
    }),
    theOffice: group('The Office case', {
      kicker: text('Small label', {max: 60}),
      title: rich('Title', {marks: ['em'], max: 200}),
      leadImage: image('Main photograph', {widths: [600, 900], ratio: 900 / 1101}),
      paragraphs: list('Story', 'Paragraph', {text: rich('Paragraph', {marks: ['strong', 'em'], max: 900})}, {min: 1, max: 6}),
      wideImage: image('Wide photograph', {widths: [800, 1400], ratio: 1400 / 933}),
    }),
    social: group('Social media', {
      kicker: text('Small label', {max: 30}),
      title: rich('Title', {marks: ['em'], max: 120}),
      cta: group('Button', ctaFields()),
      note: {type: 'note', label: 'The three Reels shown here are the first three on the Insights page. Reorder them there.'},
    }),
  }),

  press: group('Press', {
    seo: seo(),
    header: group('Page title', {
      kicker: text('Small label', {max: 40}),
      title: rich('Title', {marks: ['em'], max: 120}),
    }),
    coverageKicker: text('Coverage label', {max: 40}),
    lead: list('Featured coverage', 'Coverage', pressItem, {min: 0, max: 12}),
    moreLabel: text('Second group label', {max: 40}),
    more: list('More coverage', 'Coverage', pressItem, {min: 0, max: 24}),
    blog: group('Blog', {
      kicker: text('Small label', {max: 30}),
      title: text('Title', {max: 80}),
      empty: text('Text when there are no posts', {max: 120}),
    }),
    back: group('Closing button', ctaFields()),
  }),

  insights: group('Insights', {
    seo: seo(),
    header: group('Page title', {
      kicker: text('Small label', {max: 30}),
      title: rich('Title', {marks: ['em'], max: 120}),
      dek: text('Introduction', {max: 400, multiline: true}),
      follow: group('Follow button', ctaFields()),
    }),
    reels: list('Reels', 'Reel', reel, {min: 1, max: 12}),
    reelCtaLabel: text('Link text under each Reel', {max: 40}),
    back: group('Closing button', ctaFields()),
  }),

  opportunities: group('Opportunities', {
    seo: seo(),
    header: group('Page title', {
      kicker: text('Small label', {max: 40}),
      title: rich('Title', {marks: ['em'], max: 160}),
      dek: rich('Introduction', {marks: ['strong', 'em'], max: 900}),
    }),
    problem: group('Card 1', {kicker: text('Small label', {max: 30}), title: text('Title', {max: 80}), body: text('Text', {max: 500, multiline: true})}),
    risk: group('Card 2', {kicker: text('Small label', {max: 30}), title: text('Title', {max: 80}), body: text('Text', {max: 500, multiline: true})}),
    solution: group('Card 3', {kicker: text('Small label', {max: 30}), title: text('Title', {max: 80}), body: text('Text', {max: 500, multiline: true})}),
    turn: group('Closing argument', {
      title: rich('Title', {marks: ['em'], max: 120}),
      paragraphs: list('Paragraphs', 'Paragraph', {text: text('Paragraph', {max: 900, multiline: true})}, {min: 1, max: 4}),
    }),
    routes: list('Ways to work together', 'Route', {
      code: text('Large word', {max: 12}),
      kind: text('Small label', {max: 40}),
      title: text('Title', {max: 80}),
      body: text('Text', {max: 800, multiline: true}),
      cta: group('Button', ctaFields()),
    }, {min: 1, max: 5}),
    note: group('Important note', {
      title: text('Title', {max: 40}),
      body: text('Text', {max: 800, multiline: true}),
    }),
  }),

  contact: group('Contact', {
    seo: seo(),
    header: group('Page title', {
      kicker: text('Small label', {max: 40}),
      title: rich('Title', {marks: ['em'], max: 120}),
      dek: text('Introduction', {max: 400, multiline: true}),
    }),
    email: text('Email address', {max: 120, format: 'email'}),
    location: text('Location', {max: 60}),
    form: group('Form', {
      firstName: text('First name label', {max: 40}),
      firstNamePlaceholder: text('First name example', {max: 40}),
      lastName: text('Last name label', {max: 40}),
      lastNamePlaceholder: text('Last name example', {max: 40}),
      email: text('Email label', {max: 40}),
      emailPlaceholder: text('Email example', {max: 60}),
      reason: text('Reason label', {max: 60}),
      reasonPlaceholder: text('Reason prompt', {max: 40}),
      reasons: list('Reasons to choose from', 'Reason', {text: text('Reason', {max: 60})}, {min: 1, max: 12}),
      message: text('Message label', {max: 40}),
      messagePlaceholder: text('Message example', {max: 120}),
      submit: text('Send button', {max: 30}),
    }),
  }),

  site: group('Site Settings', {
    social: group('Social profiles', {
      instagram: url('Instagram', {optional: true, kinds: ['external']}),
      twitter: url('Twitter / X', {optional: true, kinds: ['external']}),
      facebook: url('Facebook', {optional: true, kinds: ['external']}),
      youtube: url('YouTube', {optional: true, kinds: ['external']}),
      note: {type: 'note', label: 'A profile left empty still shows its icon, but not as a link.'},
    }),
    skipLink: text('“Skip to content” text (for keyboard users)', {max: 40}),
    nav: list('Main menu', 'Menu item', link, {min: 1, max: 7}),
    navCta: group('Menu button', ctaFields()),
    footer: group('Footer', {
      name: text('Name', {max: 40}),
      line: text('Line under the name', {max: 80}),
      navTitle: text('First column title', {max: 30}),
      navLinks: list('First column links', 'Link', link, {min: 0, max: 10}),
      oppTitle: text('Second column title', {max: 30}),
      oppLinks: list('Second column links', 'Link', link, {min: 0, max: 10}),
      copyright: text('Copyright line', {max: 120}),
      sign: text('Large signature word', {max: 20}),
      cookieSettings: text('“Cookie settings” link text', {max: 40}),
    }),
  }),

  tracking: group('Tracking & Integrations', {
    consent: group('Cookie consent banner', {
      title: text('Banner title', {max: 60}),
      body: text('Banner text', {max: 400, multiline: true}),
      accept: text('Accept button', {max: 30}),
      reject: text('Reject button', {max: 30}),
      privacyUrl: url('Privacy policy link', {optional: true}),
      privacyLabel: text('Privacy policy link text', {max: 40}),
    }),
    gtm: group('Google Tag Manager', {
      enabled: toggle('Active'),
      id: trackingId('Container ID', '^GTM-[A-Z0-9]{4,10}$', 'GTM-ABC1234', {optional: true}),
    }),
    ga4: group('Google Analytics 4', {
      enabled: toggle('Active'),
      id: trackingId('Measurement ID', '^G-[A-Z0-9]{6,12}$', 'G-ABC123XYZ9', {optional: true}),
    }),
    googleAds: group('Google Ads', {
      enabled: toggle('Active'),
      id: trackingId('Conversion ID', '^AW-[0-9]{6,12}$', 'AW-123456789', {optional: true}),
    }),
    metaPixel: group('Meta Pixel', {
      enabled: toggle('Active'),
      id: trackingId('Pixel ID', '^[0-9]{10,20}$', '123456789012345', {optional: true}),
    }),
  }),

  // `liveWhen`: an article is checked like a page only once it is marked
  // "On the website"; a draft can be published around, half-finished.
  news: group('News', {
    articles: list('Articles', 'Article', article, {min: 0, max: MAX_ARTICLES, liveWhen: 'status'}),
  }),
};

/* Walk the schema with a path, for the editor ("home.about.paragraphs.2.text"). */
export function fieldAt(docId, path) {
  let node = SCHEMA[docId];
  if (!node) return null;
  for (const part of String(path).split('.').filter(Boolean)) {
    if (node.type === 'group') node = node.fields[part];
    else if (node.type === 'list') node = /^\d+$/.test(part) ? {type: 'group', fields: node.item, label: node.itemLabel} : null;
    else return null;
    if (!node) return null;
  }
  return node;
}
