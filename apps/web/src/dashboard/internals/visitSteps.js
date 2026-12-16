// ONE VISIT, READ PAGE BY PAGE (Sessions redesign, app audit 2026-09-30,
// 04-understand/sessions, brief changes 5–7). Steps sit under the page they
// happened on, with the page's time and how far the person scrolled. "Key
// steps" folds away speed, leave and scroll signals (60–70% of every timeline)
// and the form a click sent in the same second; repeats in a row collapse; a
// contact click and the click that fired it are one line; Shopify's checkout
// reads "Checkout". "Everything recorded" shows every signal, one line each.
// Names come from the one map Funnels uses (internals/eventNames.js).
// Pure — tests/visit-steps.test.ts.

import { EVENT_NAMES, purchaseWord } from './eventNames';
import { countryName } from './homeFormat';
import { duration } from './liveFormat';
import { timelineTimes } from './pathInsights';
import { channelWords, deviceWord, rowTime } from './sessionsPage';

/**
 * @typedef {{ t: string, key: string, path: string | null, detail?: string | null, quote?: boolean | null, sale?: boolean }} VisitEvent
 * @typedef {{ text: string, tone: string, tag?: string, mono?: boolean, offset: string | null, count: number, range: string | null, index: number }} VisitStep
 * @typedef {{ n: number | null, checkout: boolean, path: string, time: string, spent: string | null, scrolled: number | null, steps: VisitStep[] }} VisitGroup
 */

const CONTACT = { whatsapp: 'WhatsApp', tel: 'Phone', mailto: 'Email', sms: 'Text message', messenger: 'Messenger' };
const TOWARDS = new Set(['add_to_cart', 'checkout_start', 'checkout', 'payment_info']);
// A sale or lead: the event's own stamp (CVL-1042), or, in an answer without one, its key on the site's sale list.
const isSale = (e, saleKeys) => (typeof e.sale === 'boolean' ? e.sale : saleKeys.includes(e.key));
// Hidden under Key steps: they are signals, not things a person did.
// search_box / cart_button: a search or Add to cart sent as a form event (form-kind.ts); its own step already shows.
const SIGNALS = new Set(['pageleave', 'web_vitals', 'scroll', 'form_start', 'bot_filtered', 'search_box', 'cart_button', 'signup_left']);
const quoted = (d) => (d ? `“${d}”` : null);
const firstLine = (d) => String(d ?? '').split('\n')[0].trim();

/**
 * A step in words: { text, tone, tag?, mono? }. tone is 'win' (a step this site
 * counts as a sale or lead), 'towards' (on the way to one), 'warn' (did
 * nothing), 'broken' (an error), or 'plain'.
 * @param {VisitEvent} e
 * @param {string[]} [saleKeys]
 * @returns {{ text: string, tone: string, tag?: string, mono?: boolean }}
 */
export function stepText(e, saleKeys = []) {
  const d = e.detail ?? null;
  // CVL-562: a click's detail is the element's own words (quoted), or, with none, our description of it (quote false).
  const said = (x) => (e.quote === false ? x : quoted(x));
  const win = isSale(e, saleKeys) ? 'win' : 'plain';
  switch (e.key) {
    case 'contact_click':
      return { text: `Clicked to contact: ${CONTACT[d] ?? (d || 'a link')}`, tone: win };
    case 'purchase':
      return { text: purchaseWord().step, tone: win };
    case 'autocapture':
      return { text: d ? `Clicked ${said(d)}` : 'Clicked something with no text', tone: 'plain' };
    case 'dead_click':
      return { text: d ? `Clicked ${said(d)} and nothing happened` : 'Clicked something and nothing happened', tone: 'warn', tag: 'Did nothing' };
    case 'dead_swipe':
      return { text: 'Swiped and nothing happened', tone: 'warn', tag: 'Did nothing' };
    case 'rageclick':
      return { text: d ? `Clicked ${said(d)} again and again` : 'Clicked one spot again and again', tone: 'warn', tag: 'Again and again' };
    case 'exception':
      return { text: `Error on the page: ${firstLine(d) || 'no message'}`, tone: 'broken' };
    case 'resource_error':
      return { text: `A file failed to load: ${firstLine(d) || 'no address'}`, tone: 'broken' };
    case 'outbound_click':
      return { text: `Clicked a link to another site: ${String(d ?? '').replace(/^https?:\/\//, '')}`, tone: 'plain' };
    case 'scroll':
      return { text: `Scrolled to ${d}%`, tone: 'plain' };
    case 'pageleave':
      return { text: 'Left the page', tone: 'plain' };
    case 'web_vitals':
      return { text: 'Page speed measured', tone: 'plain' };
    case 'checkout':
      return { text: 'Started checkout', tone: 'towards' };
    default:
      if (EVENT_NAMES[e.key]) return { text: EVENT_NAMES[e.key].name, tone: TOWARDS.has(e.key) ? 'towards' : win };
      return { text: e.key, tone: 'plain', mono: true };
  }
}

const toSec = (t) => {
  const m = /^(\d{2}):(\d{2}):(\d{2})$/.exec(t ?? '');
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
};
// Seconds between two step clocks; a clock that goes backwards crossed midnight.
const between = (a, b) => {
  const x = toSec(a);
  const y = toSec(b);
  if (x == null || y == null) return null;
  return y >= x ? y - x : y + 86400 - x;
};
const isCheckout = (p) => /^\/checkouts\//.test(p ?? '');

/**
 * The visit's page groups. mode 'key' (default) or 'all'. A group starts at
 * each page view, and when a step happens on another page with no page view
 * (Shopify's checkout, or a click back on the store after it). Page views are
 * the groups' own lines, numbered; the others are not.
 * @param {VisitEvent[]} events
 * @param {{ mode?: string, saleKeys?: string[], startedAt?: string | null }} [opts]
 * @returns {VisitGroup[]}
 */
export function visitGroups(events, { mode = 'key', saleKeys = [], startedAt = null } = {}) {
  const evs = events ?? [];
  const times = timelineTimes(evs, startedAt);
  const groups = [];
  let cur = null;
  let n = 0;
  evs.forEach((e, i) => {
    const signal = SIGNALS.has(e.key);
    if (e.key === 'pageview' || !cur || (!signal && e.path && e.path !== cur.path)) {
      const page = e.key === 'pageview';
      if (page) n += 1;
      cur = { n: page ? n : null, checkout: !page && isCheckout(e.path), path: e.path ?? '', t: e.t, at: i, events: [] };
      groups.push(cur);
      if (page) return;
    }
    cur.events.push({ e, i, offset: times[i]?.elapsed ?? null });
  });
  const lastT = evs.length ? evs[evs.length - 1].t : null;
  return groups.map((g, gi) => {
    const next = groups[gi + 1];
    const secs = between(g.t, next ? next.t : lastT);
    const depths = g.events.filter(({ e }) => e.key === 'scroll' && e.path === g.path).map(({ e }) => Number(e.detail)).filter(Number.isFinite);
    return {
      n: g.n,
      checkout: g.checkout,
      path: g.path,
      time: g.t,
      spent: secs == null ? null : duration(secs * 1000),
      scrolled: depths.length ? Math.max(...depths) : null,
      steps: mode === 'all' ? allSteps(g, saleKeys) : keySteps(g, saleKeys),
    };
  });
}

function allSteps(g, saleKeys) {
  return g.events.map(({ e, i, offset }) => {
    const s = stepText(e, saleKeys);
    const away = e.path && e.path !== g.path ? ` · ${e.path}` : '';
    return { ...s, text: `${s.text}${away}`, offset, count: 1, range: null, index: i };
  });
}

function keySteps(g, saleKeys) {
  const evs = g.events;
  const same = (a, b) => a.e.t === b.e.t && a.e.path === b.e.path;
  const out = [];
  for (const cur of evs) {
    const { e } = cur;
    if (SIGNALS.has(e.key)) continue;
    // The click that fired a contact click, in the same second on the same page: one line.
    if (e.key === 'autocapture' && evs.some((o) => o.e.key === 'contact_click' && same(o, cur))) continue;
    // A form the click sent in the same second (Shopify's Add to cart is a form).
    if (e.key === 'form_submit' && evs.some((o) => o.e.key === 'autocapture' && same(o, cur))) continue;
    let s = stepText(e, saleKeys);
    if (e.key === 'contact_click') {
      const click = evs.find((o) => o.e.key === 'autocapture' && same(o, cur) && o.e.detail);
      if (click) s = { ...s, text: `${s.text}, ${click.e.quote === false ? click.e.detail : `“${click.e.detail}”`}` };
    }
    const prev = out[out.length - 1];
    if (prev && prev.text === s.text && prev.key === e.key) {
      prev.count += 1;
      prev.range = `${prev.first} – ${e.t}`;
      continue;
    }
    out.push({ ...s, key: e.key, first: e.t, offset: cur.offset, count: 1, range: null, index: cur.i });
  }
  return out.map(({ key, first, ...s }) => s);
}

// Steps towards a sale, in order; the last one present is how far the visit got.
const FURTHEST = [
  ['add_to_cart', 'Added to cart'],
  ['checkout_start', 'Started checkout'],
  ['payment_info', 'Entered payment details'],
];

/**
 * What the visit reached: its sale or lead, its dead clicks, its errors, or how far a store visit got.
 * @param {VisitEvent[]} events
 * @param {{ converted?: boolean, saleKeys?: string[] }} [opts]
 */
export function visitOutcome(events, { converted = false, saleKeys = [] } = {}) {
  const evs = events ?? [];
  const at = (keys) => evs.findIndex((e) => keys.includes(e.key));
  const count = (keys) => evs.filter((e) => keys.includes(e.key)).length;
  let sale = null;
  const si = converted ? evs.findIndex((e) => isSale(e, saleKeys)) : -1;
  // CVL-1042: a page view is the sale only on its rule's page, so it is named by that page, never "Viewed any page".
  const saleWords = (e) => (e.key === 'pageview' && e.path ? `Viewed ${e.path}` : stepText(e, saleKeys).text);
  if (si >= 0) sale = { text: `${saleWords(evs[si])} at ${evs[si].t}`, index: si };
  const deadN = count(['dead_click', 'dead_swipe', 'rageclick']);
  const errN = count(['exception']);
  let furthest = null;
  if (!converted && !evs.some((e) => e.key === 'purchase')) {
    const keys = (k) => (k === 'checkout_start' ? ['checkout_start', 'checkout'] : [k]);
    const reached = [...FURTHEST].reverse().find(([k]) => count(keys(k)) > 0);
    if (reached) {
      const n = count(keys(reached[0]));
      furthest = `Furthest step: ${reached[1]}${n > 1 ? `, ${n} times` : ''}. No purchase in this visit.`;
    }
  }
  return {
    sale,
    dead: deadN ? { n: deadN, index: at(['dead_click', 'dead_swipe', 'rageclick']) } : null,
    errors: errN ? { n: errN, index: at(['exception']) } : null,
    furthest,
  };
}

/** "Oct 4, 00:38 – 00:46", or "Oct 4, 23:50 – Oct 5, 00:10" across midnight. */
export function visitSpan(s) {
  const start = s?.started_at ?? '';
  const end = s?.lastAt ?? '';
  if (!end || end === start) return rowTime(start);
  return end.slice(0, 10) === start.slice(0, 10) ? `${rowTime(start)} – ${end.slice(11, 16)}` : `${rowTime(start)} – ${rowTime(end)}`;
}

/** The pane's facts: device · country · channel · pages · length. */
export function visitFacts(s) {
  const pages = s?.pages ?? 0;
  return [
    deviceWord(s?.device, s?.started_at),
    s?.country ? countryName(s.country) : null,
    channelWords({ channel: s?.countedChannel ?? s?.channel, utmSource: s?.utmSource, clickIdKind: s?.clickIdKind }),
    pages > 0 ? `${pages} ${pages === 1 ? 'page' : 'pages'}` : 'No page view recorded',
    duration(s?.lengthMs ?? 0),
  ].filter(Boolean).join(' · ');
}
