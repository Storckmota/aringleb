/* Tracking configuration as the public page receives it.

   Only identifiers reach the page: each one re-checked against its pattern
   here, so a value that slipped past an older validator still cannot carry
   code. There is no field for custom script anywhere in the CMS; the
   scripts that use these IDs are fixed and live in js/consent.js. */

import {SCHEMA} from './schema.mjs';

const SERVICES = ['gtm', 'ga4', 'googleAds', 'metaPixel'];

export function enabledIds(tracking) {
  const out = {};
  for (const key of SERVICES) {
    const field = SCHEMA.tracking.fields[key].fields.id;
    const svc = tracking?.[key];
    const id = typeof svc?.id === 'string' ? svc.id.trim() : '';
    if (svc?.enabled === true && id && new RegExp(field.pattern).test(id)) out[key] = id;
  }
  return out;
}

export function trackingActive(tracking) {
  return Object.keys(enabledIds(tracking)).length > 0;
}

export function trackingConfig(tracking) {
  const ids = enabledIds(tracking);
  const c = tracking?.consent || {};
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const privacy = typeof c.privacyUrl === 'string' && /^(https:\/\/|\/)[^\s"'<>]*$/.test(c.privacyUrl) && !c.privacyUrl.startsWith('//') ? c.privacyUrl : '';
  return {
    v: 1,
    gtm: ids.gtm || '',
    ga4: ids.ga4 || '',
    ads: ids.googleAds || '',
    meta: ids.metaPixel || '',
    text: {
      title: str(c.title, 60),
      body: str(c.body, 400),
      accept: str(c.accept, 30),
      reject: str(c.reject, 30),
      privacyUrl: privacy,
      privacyLabel: str(c.privacyLabel, 40),
    },
  };
}

/* Duplicate-install warnings for the Tracking & Integrations screen. */
export function trackingWarnings(tracking) {
  const ids = enabledIds(tracking);
  const warnings = [];
  if (ids.gtm && ids.ga4) warnings.push('Google Tag Manager and Google Analytics 4 are both on. If GA4 is already set up inside your Tag Manager container, turn GA4 off here, or every visit will be counted twice.');
  if (ids.gtm && ids.googleAds) warnings.push('Google Tag Manager and Google Ads are both on. If the Google Ads tag is already inside your Tag Manager container, turn Google Ads off here to avoid double-counted conversions.');
  if (ids.gtm && ids.metaPixel) warnings.push('If the Meta Pixel is also installed inside your Tag Manager container, turn it off here so it does not fire twice.');
  return warnings;
}
