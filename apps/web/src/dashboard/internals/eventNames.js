import { ACTIONS, FUNNEL_WORDS, STUCK, purchaseWords } from '../../../../../packages/db/src/owner-words';
import { PAGE_TYPE_ONE } from '../../../../../packages/db/src/page-types/types';
// ONE EVENT-NAME MAP (Funnels redesign, app audit 2026-09-30, brief add 4).
//
// Every label on the Funnels page was a tracker key — "pageview", "add_to_cart",
// "contact_click" — and an owner reads "Added to cart", not "add_to_cart". This
// is a fixed list of the keys the tracker sends, in words. Words, not data: it
// needs no schema change, and a key that is not here is shown as itself (the
// page sets it in mono) rather than given a guessed name. Live's liveSteps.js
// can share it later.
//
// Each key has a name ("Added to cart"), a "to" form for "went on to …"
// ("add to cart"), and a group for the step picker.
// Tests: apps/web/tests/eventNames.test.ts.


// CVL-572: what a `purchase` is on the site on screen (owner-words.ts purchaseWords). One site is on screen at a time,
// so the dashboard sets it here, as it sets the report zone (reportZone.js), rather than threading it through ~30 formatters.
let purchase = purchaseWords(null);

/** Called by the dashboard with the type of the site on screen, null until it is known. */
export function setPurchaseSite(siteType) {
  purchase = purchaseWords(siteType);
}

export const purchaseWord = () => purchase;

export const EVENT_NAMES = {
  pageview: { name: ACTIONS.pageview, to: 'view a page', group: 'pages' },
  // Towards a sale or lead
  add_to_cart: { name: ACTIONS.add_to_cart, to: 'add to cart', group: 'sale' },
  checkout_start: { name: ACTIONS.checkout_start, to: 'start checkout', group: 'sale' },
  payment_info: { name: 'Entered payment details', to: 'enter payment details', group: 'sale' },
  purchase: { get name() { return purchase.name; }, get to() { return purchase.to; }, group: 'sale' },
  contact_click: { name: ACTIONS.contact_click, to: 'tap to get in touch', group: 'sale' },
  form_start: { name: ACTIONS.form_start, to: 'start a form', group: 'sale' },
  form_submit: { name: ACTIONS.form_submit, to: 'send a form', group: 'sale' },
  // Other things people do
  pageleave: { name: 'Left a page', to: 'leave a page', group: 'other' },
  scroll: { name: 'Scrolled', to: 'scroll', group: 'other' },
  autocapture: { name: 'Clicked something', to: 'click something', group: 'other' },
  outbound_click: { name: 'Clicked a link to another site', to: 'click a link to another site', group: 'other' },
  site_search: { name: ACTIONS.site_search, to: 'search the site', group: 'other' },
  video_play: { name: 'Played a video', to: 'play a video', group: 'other' },
  video_pause: { name: 'Paused a video', to: 'pause a video', group: 'other' },
  form_abandon: { name: ACTIONS.form_abandon, to: 'leave a form unsent', group: 'other' },
  dead_click: { name: STUCK.dead_click, to: 'click and have nothing happen', group: 'other' },
  dead_swipe: { name: STUCK.dead_swipe, to: 'swipe and have nothing happen', group: 'other' },
  rageclick: { name: STUCK.rageclick, to: 'click again and again', group: 'other' },
  // D20: named so the live feed says them in words; still HIDDEN_EVENT_KEYS, so never offered as a step.
  web_vitals: { name: ACTIONS.web_vitals, to: 'have a speed check', group: 'other' },
  exception: { name: ACTIONS.exception, to: 'have something break on the page', group: 'other' },
  resource_error: { name: ACTIONS.resource_error, to: "have a file that didn't load", group: 'other' },
  // An email sign-up box is not a form (D22).
  signup_seen: { name: ACTIONS.signup_seen, to: 'see your email sign-up', group: 'other' },
  signup_closed: { name: ACTIONS.signup_closed, to: 'close the sign-up popup', group: 'other' },
  signup_joined: { name: ACTIONS.signup_joined, to: 'join your email list', group: 'other' },
};

/** Never offered as a step: bot reports, speed readings and errors are not
 *  things a person does. */
export const HIDDEN_EVENT_KEYS = ['bot_filtered', 'web_vitals', 'resource_error', 'exception', 'search_box', 'cart_button', 'signup_left'];

export const PICKER_GROUPS = [
  ['sale', 'Towards a sale or lead'],
  ['pages', 'Pages'],
  ['other', 'Other things people do'],
];

const ORDER = Object.keys(EVENT_NAMES);

// PT16 — HOW SOMEONE GOT IN TOUCH. A contact_click step may be narrowed to one
// way of getting in touch (`properties.method`); these are its words. The
// values are the tracker's and the 0313 constraint's, nothing else.
export const CONTACT_METHOD_NAMES = {
  whatsapp: { name: 'WhatsApp tap', to: 'tap WhatsApp', did: 'tapped WhatsApp', option: 'WhatsApp' },
  tel: { name: 'Phone tap', to: 'tap the phone number', did: 'tapped the phone number', option: 'Phone' },
  mailto: { name: 'Email tap', to: 'tap the email address', did: 'tapped the email address', option: 'Email' },
  sms: { name: 'Text message tap', to: 'tap to send a text message', did: 'tapped to send a text message', option: 'Text message' },
  messenger: { name: 'Messenger tap', to: 'tap Messenger', did: 'tapped Messenger', option: 'Messenger' },
};

/** The editor's "How they got in touch" choices; null is any way. */
export const CONTACT_METHOD_OPTIONS = [
  { value: null, label: 'Any way' },
  ...Object.entries(CONTACT_METHOD_NAMES).map(([value, m]) => ({ value, label: m.option })),
];

/** CVL-388 S16: a contact tap or a form sent, as one step, is the lead-gen result. */
const GOT_IN_TOUCH_KEYS = ['contact_click', 'form_submit'];

/**
 * One step in words: `text` for a table or a tab, `to` for "went on to …",
 * `known` false when the key is not on the list (shown as itself).
 * CVL-388 S16: a page group ("Saw a service page") and a step that counts more than one event
 * ("Got in touch") are named for what they mean.
 * @param {{ event: string, path?: string | null, method?: string | null, pageType?: string | null, or?: string[] | null }} step
 */
export function stepName({ event, path, method, pageType, or }) {
  if (event === 'visit') return { text: FUNNEL_WORDS.visited, to: 'visit', did: 'visited', known: true, key: event };
  if (event === 'pageview' && pageType && PAGE_TYPE_ONE[pageType]) {
    const page = PAGE_TYPE_ONE[pageType].toLowerCase();
    return { text: `Saw ${page}`, to: `see ${page}`, did: `saw ${page}`, known: true, key: event };
  }
  if (Array.isArray(or) && or.length > 0) {
    const keys = [event, ...or];
    if (keys.every((k) => GOT_IN_TOUCH_KEYS.includes(k))) {
      return { text: FUNNEL_WORDS.gotInTouch, to: 'get in touch', did: 'got in touch', known: true, key: event, raw: keys.join(' or ') };
    }
    const named = keys.map((k) => stepName({ event: k }));
    const known = named.every((n) => n.known);
    return {
      text: named.map((n) => n.text).join(' or '),
      to: named.map((n) => n.to).join(' or '),
      known,
      key: event,
      ...(known ? { raw: keys.join(' or ') } : {}),
    };
  }
  const p = (path ?? '').trim();
  const m = event === 'contact_click' && method ? CONTACT_METHOD_NAMES[method] : null;
  const e = m ?? EVENT_NAMES[event];
  if (event === 'pageview') {
    // '/' matches every address, so "a / page" would say something false.
    if (!p) return { text: e.name, to: e.to, known: true, key: event };
    if (p === '/') {
      return { text: 'Viewed a page whose address contains /', to: 'view a page whose address contains /', known: true, key: event };
    }
    return { text: `Viewed a ${p} page`, to: `view a ${p} page`, known: true, key: event };
  }
  if (m) {
    const on = p ? ` on ${p}` : '';
    return { text: `${m.name}${on}`, to: `${m.to}${on}`, did: `${m.did}${on}`, known: true, key: event, raw: event };
  }
  // CVL-763 follow-up (UX review a1 C4): `raw` is the tracker's own name, shown small under a named step.
  if (e) return { text: p ? `${e.name} on ${p}` : e.name, to: p ? `${e.to} on ${p}` : e.to, known: true, key: event, raw: event };
  return { text: p ? `${event} on ${p}` : event, to: `do “${event}”${p ? ` on ${p}` : ''}`, known: false, key: event };
}

/** A step's name after "people who …": "added to cart", "tapped WhatsApp".
 *  Every name on the list is already a past-tense phrase except the contact
 *  method nouns, which carry their own `did`. */
export const didText = (named) =>
  named?.did ?? (named?.text ? `${named.text[0].toLowerCase()}${named.text.slice(1)}` : '');

/**
 * The step picker's options, grouped: towards a sale or lead, pages, then
 * everything else. Named keys in the map's order; keys with no name last, as
 * themselves, alphabetically. `keep` is the steps' own keys, offered even when
 * the site has not sent them in this range, so a saved step never vanishes
 * from its own picker.
 * @param {string[]} keys
 * @param {string[]} [keep]
 */
export function pickerGroups(keys = [], keep = []) {
  const hidden = new Set(HIDDEN_EVENT_KEYS);
  const all = [...new Set([...keys, ...keep])].filter((k) => k && !hidden.has(k));
  const named = all.filter((k) => EVENT_NAMES[k]).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  const unnamed = all.filter((k) => !EVENT_NAMES[k]).sort();
  const option = (k) => ({ key: k, name: EVENT_NAMES[k]?.name ?? k, known: Boolean(EVENT_NAMES[k]) });
  return PICKER_GROUPS.map(([group, label]) => ({
    group,
    label,
    options: [
      ...named.filter((k) => EVENT_NAMES[k].group === group),
      ...(group === 'other' ? unnamed : []),
    ].map(option),
  })).filter((g) => g.options.length > 0);
}
