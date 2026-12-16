/**
 * YOUR SITE'S TYPE — every word an owner reads about it, said once (Page types epic, slice PT27).
 *
 * The five in the fixed order, as packages/db/src/page-types/site-type.ts says them (SITE_TYPE_LABELS,
 * SITE_TYPE_ONE; apps/web/tests/site-type-ui.test.ts holds the two equal). The reason line comes from
 * the server, built from page-type counts. No method is ever named.
 */

export const SITE_TYPE_ORDER = ['shop', 'service', 'lead_gen', 'saas', 'content'];

export const SITE_TYPE_NAMES = Object.freeze({
  shop: 'Shop',
  service: 'Service business',
  lead_gen: 'Lead-gen site',
  saas: 'SaaS',
  content: 'Content site',
});

export const SITE_TYPE_ONE = Object.freeze({
  shop: 'a shop',
  service: 'a service business',
  lead_gen: 'a lead-gen site',
  saas: 'a SaaS product',
  content: 'a content site',
});

/** "A service business" — an answer button. */
export const answerFor = (t) => {
  const one = SITE_TYPE_ONE[t] ?? t;
  return one.charAt(0).toUpperCase() + one.slice(1);
};

/** Home, beside the result word while the type is our guess: "Sign-ups (our guess): your site looks like a SaaS product, …" (CVL-921 S8). */
export const ourGuess = (resultWord, t) => `${resultWord} (our guess): your site looks like ${SITE_TYPE_ONE[t] ?? t}, so that is what Home counts.`;
export const CONFIRM = 'Confirm';
export const yourSite = (t) => `Your site: ${SITE_TYPE_ONE[t] ?? t}`;
export const siteQuestion = (a, b) => `Is your site ${SITE_TYPE_ONE[a] ?? a} or ${SITE_TYPE_ONE[b] ?? b}?`;
export const IS_THAT_RIGHT = 'Is that right?';
export const YES = 'Yes';
export const CHANGE = 'Change';
export const SOMETHING_ELSE = 'Something else';
export const SITE_TYPE_LABEL = 'Site type';
export const SITE_TYPE_HELP = 'What kind of site this is, read from what its pages are. The SEO room uses it to judge whether a page like yours can rank for a search.';
export const NO_SITE_TYPE = 'Not known yet: it shows once your site has been read.';
export const changeSiteType = (t) => (t ? `Change site type, now ${SITE_TYPE_NAMES[t] ?? t}` : 'Pick a site type');
export const siteTypeSaved = (t) => `Your site is now ${SITE_TYPE_ONE[t] ?? t}.`;
export const SITE_TYPE_FAILED = 'That did not save. Try again in a moment.';
export const SITE_TYPE_CANT_LOAD = "We couldn't load your site type just now.";

/** The SEO room's header: "Service business (estimated)", "Lead-gen site", "Site type: needs you"; null without one. */
export function siteTypeMeta(st) {
  if (!st || !st.status) return null;
  if (st.status === 'needs_you') return 'Site type: needs you';
  const name = SITE_TYPE_NAMES[st.type];
  if (!name) return null;
  return st.status === 'estimated' ? `${name} (estimated)` : name;
}
