// The Sessions page's pure pieces (redesign, app audit 2026-09-30,
// 04-understand/sessions; built on fix batch m3–4, PR8). What the URL holds, the
// list request, the scope line, the quick views and menus with their RANGE
// counts, the two-line rows and the next step when nothing matches. Every
// number is the server's, for the whole range (sessions-sql.mjs) — never the
// loaded rows'. No fetches, no JSX — seam-tested in tests/sessions-page.test.ts.

import { CHANNELS, channelName } from './analyticsModel';
import { EVENT_NAMES, purchaseWord } from './eventNames';
import { countryName, dayLabel, fullNumber, span } from './homeFormat';
import { duration } from './liveFormat';
import { clickIdLabel } from './pathInsights';
import { wallMs, zoneWords } from './reportZone';

/** Rows per page; tests/sessions-page.test.ts pins it to the server's SESSIONS_PAGE. */
export const PAGE_SIZE = 50;

export const VIEWS = ['all', 'converted', 'error', 'deadOrRage'];
export const DEVICES = ['desktop', 'phone-or-tablet', 'none'];
// The menu's words → the server's column and direction.
export const SORTS = {
  newest: { label: 'Newest first', sort: 'started', dir: 'desc' },
  oldest: { label: 'Oldest first', sort: 'started', dir: 'asc' },
  longest: { label: 'Longest first', sort: 'length', dir: 'desc' },
  pages: { label: 'Most pages', sort: 'pages', dir: 'desc' },
};

export const NO_FILTERS = {
  view: 'all', event: '', didnt: '', path: '', channel: '', device: '', country: '', replay: false, sort: 'newest',
};
const TEXT_KEYS = ['event', 'didnt', 'path', 'channel', 'country'];

/** The page's state from the route (#/sessions?view=…&channel=paid …); a value it does not know is dropped. */
export function filtersFrom(params) {
  const p = params ?? {};
  const f = { ...NO_FILTERS };
  if (VIEWS.includes(p.view)) f.view = p.view;
  for (const k of TEXT_KEYS) if (typeof p[k] === 'string') f[k] = p[k];
  if (DEVICES.includes(p.device)) f.device = p.device;
  if (p.replay === '1') f.replay = true;
  if (Object.hasOwn(SORTS, p.sort ?? '')) f.sort = p.sort;
  return f;
}

/** The route params for a state and the open visit; defaults are left out. */
export function paramsFor(f, session) {
  const out = {};
  for (const [k, v] of Object.entries(f)) {
    if (v === NO_FILTERS[k] || v == null) continue;
    out[k] = v === true ? '1' : v;
  }
  if (session) out.session = session;
  return out;
}

/** True when anything narrows the list (the sort does not). */
export const filtersActive = (f) => Object.keys(NO_FILTERS).some((k) => k !== 'sort' && f[k] !== NO_FILTERS[k]);

/** QA-013: the range had too many visits to count what each did in time: the steps are listed, uncounted. */
export const DID_UNCOUNTED = 'What visits did is listed without counts: this range has too many visits to count them quickly.';
/** QA-013 (PRE-PASS #995): /sessions-did failed outright — the picker says so instead of silently losing its steps. */
export const DID_FAILED = 'What visits did could not be loaded just now, so those choices are missing. The list is complete.';

/** QA-012: /sessions answered { refused: 'too_slow' } — the read ran past the database's time box.
 *  `on`: the filters' own labels (activeFilters), named so "with …" points at something. */
export const sessionsTooSlowLine = (from, to, on) =>
  `There are too many visits in ${span(from, to)}${on.length ? ` with ${on.join(' · ')}` : ''} to load quickly. Nothing is lost.`;

/** The /sessions request for the range, view, filters and sort (first page). */
export function sessionsUrl({ ws, from, to, filters = NO_FILTERS }) {
  const q = new URLSearchParams({ ws, from, to });
  if (filters.view !== 'all') q.set('view', filters.view);
  for (const k of ['event', 'didnt', 'path', 'channel', 'device', 'country']) {
    const v = String(filters[k] ?? '').trim();
    if (v) q.set(k, v);
  }
  if (filters.replay) q.set('replay', '1');
  const s = SORTS[filters.sort] ?? SORTS.newest;
  if (filters.sort !== 'newest') {
    q.set('sort', s.sort);
    q.set('dir', s.dir);
  }
  return `/sessions?${q}`;
}

// ---- Words ----------------------------------------------------------------

const lower1 = (s) => s.charAt(0).toLowerCase() + s.slice(1);
/** A step's name (the map Funnels uses), and the error keys Funnels never offers. */
const EXTRA_NAMES = { exception: 'Error on the page', resource_error: 'A file failed to load', checkout: 'Started checkout' };
export const stepName = (k) => EVENT_NAMES[k]?.name ?? EXTRA_NAMES[k] ?? k;

// The sale-or-lead steps this site counts that happened in the range; all of them when none did.
const saleKeysSeen = (saleSteps, did) => {
  // QA-013: an uncounted step (n null: the range was too big to count it) was still seen.
  const seen = (saleSteps ?? []).filter((k) => (did ?? []).some((d) => d.v === k && (d.n == null || d.n > 0)));
  return seen.length ? seen : (saleSteps ?? []);
};
const SALE_WORDS = {
  get purchase() { return purchaseWord().caption; },
  contact_click: 'a click to contact you: WhatsApp, phone, email, text or Messenger',
};

// CVL-1042: a step that counts only by a rule (a page view only on one page), said with where it counts.
const ruleWords = ({ key, rule }) => {
  const where = (rule?.patterns ?? []).join(' or ');
  if (key === 'pageview' && where) return `a visit to ${where}`;
  return where ? `“${stepName(key)}” on ${where}` : `“${stepName(key)}”`;
};

/** What “Sale or lead” counts on this site, said beside the number. `saleRules`: the steps that count only by a rule. */
export function saleCaption(saleSteps, did, saleRules = []) {
  const keys = saleKeysSeen(saleSteps, did);
  if (!keys.length && !saleRules.length) return 'Nothing on this site counts as a sale or lead yet.';
  const words = [...keys.map((k) => SALE_WORDS[k] ?? `“${stepName(k)}”`), ...saleRules.map(ruleWords)].join(' or ');
  const limit = keys.includes('contact_click') ? ' We see the click, not whether a message was sent.' : '';
  return `“Sale or lead” here is ${words}.${limit}`;
}

const DEVICE_WORDS = { desktop: 'Computer', 'phone-or-tablet': 'Phone or tablet', none: 'Not recorded' };
const deviceLabel = (v) => DEVICE_WORDS[v] ?? v;
const channelLabel = (v) => (v === 'unknown' ? 'Not recorded' : channelName(v));

function viewPhrase(view, saleSteps, did, saleRules) {
  if (view === 'error') return 'had a page error';
  if (view === 'deadOrRage') return 'had a click that did nothing';
  if (saleRules?.length) return 'were a sale or lead';
  const keys = saleKeysSeen(saleSteps, did);
  if (keys.length === 1 && keys[0] === 'contact_click') return 'clicked to contact you';
  if (keys.length === 1 && keys[0] === 'purchase') return purchaseWord().phrase;
  return 'were a sale or lead';
}

/** One phrase per filter that is on: what the matching visits did. */
function phrases(f, saleSteps, did, saleRules) {
  const out = [];
  if (f.view !== 'all') out.push(viewPhrase(f.view, saleSteps, did, saleRules));
  if (f.event || f.didnt) {
    const yes = f.event ? lower1(stepName(f.event)) : '';
    const no = f.didnt ? `did not ${EVENT_NAMES[f.didnt]?.to ?? `do “${f.didnt}”`}` : '';
    out.push([yes, no].filter(Boolean).join(' and '));
  }
  if (f.path.trim()) out.push(`visited a page whose address contains “${f.path.trim()}”`);
  if (f.channel) out.push(`came from ${channelLabel(f.channel)}`);
  if (f.device) out.push(f.device === 'none' ? 'had no device recorded' : `were on a ${deviceLabel(f.device).toLowerCase()}`);
  if (f.country) out.push(`came from ${countryName(f.country)}`);
  if (f.replay) out.push('have a replay');
  return out;
}

/** "Aug 8 – Oct 4", with the years when the range crosses one. */
export function rangeWords(from, to) {
  if (from === to) return dayLabel(from);
  if (from.slice(0, 4) !== to.slice(0, 4)) return `${dayLabel(from)}, ${from.slice(0, 4)} – ${dayLabel(to)}, ${to.slice(0, 4)}`;
  return `${dayLabel(from)} – ${dayLabel(to)}`;
}

/** A share with one decimal, never a misleading 0.0%. */
function share(n, total) {
  const p = (n / total) * 100;
  return p > 0 && p < 0.05 ? 'under 0.1%' : `${p.toFixed(1)}%`;
}

/**
 * The honest base above the list: the range's count, or how many of them match and what they did.
 * @param {{ total: number, matched?: number, filters: any, saleSteps?: string[], saleRules?: Array<{ key: string, rule: any }>, did?: Array<{ v: string, n: number }>, from: string, to: string }} p
 */
export function scopeLine({ total, matched, filters, saleSteps, saleRules, did, from, to }) {
  const tail = ` · ${rangeWords(from, to)}, ${zoneWords()}`;
  if (!filtersActive(filters)) return `${fullNumber(total)} ${total === 1 ? 'visit' : 'visits'}${tail}`;
  const n = matched ?? 0;
  const head = `${fullNumber(n)} of ${fullNumber(total)} visits`;
  if (n === 0 || !total) return `${head}${tail}`;
  const said = phrases(filters, saleSteps, did, saleRules);
  return `${head} (${share(n, total)}) ${said.length === 1 ? said[0] : 'match these filters'}${tail}`;
}

// ---- Views and menus --------------------------------------------------------

/** The quick views, each with its range count and the colour of what it means. */
export function viewTabs(counts) {
  const v = counts?.views ?? {};
  return [
    { key: 'all', label: 'All visits', n: v.all ?? 0, sev: null },
    { key: 'converted', label: 'Sale or lead', n: v.converted ?? 0, sev: 'win' },
    { key: 'error', label: 'Page errors', n: v.error ?? 0, sev: 'broken' },
    { key: 'deadOrRage', label: 'Clicks that did nothing', n: v.deadOrRage ?? 0, sev: 'warn' },
  ];
}

/** @typedef {{ value: string, label: string, n: number, known?: boolean }} MenuOption */

/**
 * The Channel, Device and Country menus, each choice with its range count.
 * @param {any} counts
 * @returns {{ channel: MenuOption[], device: MenuOption[], country: MenuOption[] }}
 */
export function menus(counts) {
  const channel = (counts?.channel ?? [])
    .filter((c) => c.n > 0)
    .map((c) => ({ value: c.v, label: channelLabel(c.v), n: c.n, known: c.v === 'unknown' || Boolean(CHANNELS[c.v]) }))
    .sort((a, b) => (a.value === 'unknown') - (b.value === 'unknown') || b.n - a.n);
  const by = Object.fromEntries((counts?.device ?? []).map((d) => [d.v, d.n]));
  const device = [
    { value: 'desktop', label: 'Computer', n: by.desktop ?? 0 },
    { value: 'phone-or-tablet', label: 'Phone or tablet', n: (by.mobile ?? 0) + (by.tablet ?? 0) },
    { value: 'none', label: 'Not recorded', n: by.none ?? 0 },
  ].filter((d) => d.n > 0);
  const country = (counts?.country ?? []).map((c) => ({ value: c.v, label: countryName(c.v), n: c.n }));
  return { channel, device, country };
}

// Signals, not steps: never offered in "What they did".
const NOT_STEPS = new Set(['pageview', 'pageleave', 'web_vitals', 'scroll', 'bot_filtered', 'search_box', 'cart_button', 'signup_left']);
const PROBLEMS = ['dead_click', 'dead_swipe', 'rageclick', 'exception', 'resource_error'];
const ORDER = [...Object.keys(EVENT_NAMES), ...PROBLEMS];

/**
 * "What they did": the site's own steps with their range counts, grouped.
 * @param {Array<{ v: string, n: number | null, about?: boolean }> | undefined} did — n is null when the range was too big to count (QA-013); about when it is a cut sketch's estimate (QA-098)
 * @returns {Array<{ label: string, options: MenuOption[] }>}
 */
export function didGroups(did) {
  const rows = (did ?? []).filter((d) => (d.n == null || d.n > 0) && !NOT_STEPS.has(d.v));
  const rank = (k) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length);
  rows.sort((a, b) => rank(a.v) - rank(b.v) || a.v.localeCompare(b.v));
  // QA-098: a count from a cut sketch (a busy site's long range, flip 2) is an estimate and reads "about N".
  const option = (d) => ({ value: d.v, label: stepName(d.v), n: d.n, about: d.about === true, known: d.v in EVENT_NAMES || d.v in EXTRA_NAMES });
  const sale = rows.filter((d) => EVENT_NAMES[d.v]?.group === 'sale' || d.v === 'checkout');
  const problems = rows.filter((d) => PROBLEMS.includes(d.v));
  const other = rows.filter((d) => !sale.includes(d) && !problems.includes(d));
  return [
    { label: 'Towards a sale or lead', options: sale.map(option) },
    { label: 'Problems', options: problems.map(option) },
    { label: 'Other', options: other.map(option) },
  ].filter((g) => g.options.length > 0);
}

// ---- Rows -------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 'YYYY-MM-DD HH:MM' (the site's time) → "Oct 4, 19:24"; with the year when the range crosses one. */
export function rowTime(at, withYear = false) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2})/.exec(at ?? '');
  if (!m) return at ?? '';
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}${withYear ? `, ${m[1]}` : ''}, ${m[4]}`;
}

// [removed when published: a note that named a real site or a private business detail]
const FIX_AT = Date.parse('2026-10-04T09:42:00Z');
/** A visit's device as people say it. */
export function deviceWord(device, startedAt) {
  if (device === 'desktop') return 'Computer';
  if (device === 'mobile') return 'Phone';
  if (device === 'tablet') return wallMs(startedAt ?? '') < FIX_AT ? 'Phone or tablet' : 'Tablet';
  return device ? device : 'Device not recorded';
}

/** "Paid ads, Google ads click", "AI chat links: chatgpt.com", "Channel not recorded". */
export function channelWords({ channel, utmSource, clickIdKind }) {
  if (!channel || channel === 'unknown') return 'Channel not recorded';
  const name = channelName(channel);
  if (channel === 'paid') return clickIdKind ? `${name}, ${clickIdLabel(clickIdKind)}` : name;
  return utmSource ? `${name}: ${utmSource}` : name;
}

const pagesWord = (n) => (n > 0 ? `${fullNumber(n)} ${n === 1 ? 'page' : 'pages'}` : 'No page view recorded');

/** The row's second line: device · channel · country · pages · length. */
export function rowFacts(r) {
  return [deviceWord(r.device, r.startedAt), channelWords(r), r.country, pagesWord(r.pages ?? 0), duration(r.lengthMs ?? 0)]
    .filter(Boolean).join(' · ');
}

/** One mark per fault, in the colour of what it means. */
export function rowMarks(r, saleTitle = null) {
  const out = [];
  if (r.converted) out.push({ label: 'Sale or lead', sev: 'win', title: saleTitle });
  if (r.errors > 0) out.push({ label: r.errors === 1 ? 'Error' : `${fullNumber(r.errors)} errors`, sev: 'broken', title: null });
  const dead = (r.dead ?? 0) + (r.rage ?? 0);
  if (dead > 0) {
    const title = [r.dead ? `${r.dead} did nothing` : '', r.rage ? `${r.rage} clicked again and again` : ''].filter(Boolean).join(', ');
    out.push({ label: dead === 1 ? 'Click did nothing' : `${fullNumber(dead)} clicks did nothing`, sev: 'warn', title });
  }
  return out;
}

/** The list's header: how much of the match is on screen. */
export function listHeader({ shown, matched, complete }) {
  return complete ? `Showing all ${fullNumber(matched)}` : `Showing 1–${fullNumber(shown)} of ${fullNumber(matched)}`;
}

/** How many of the matches are Shopify checkout pages only, and for how many we found the earlier visit. */
export function checkoutNote({ matched, checkoutOnly }) {
  const n = checkoutOnly?.n ?? 0;
  if (!n) return null;
  return `${fullNumber(n)} of these ${fullNumber(matched)} ${n === 1 ? 'is' : 'are'} checkout pages only. Your store’s checkout reports as its own visit, so the pages these people looked at first sit in an earlier visit. We found that visit for ${fullNumber(checkoutOnly.withEarlier ?? 0)} of the ${fullNumber(n)}.`;
}

// ---- When nothing matches -----------------------------------------------------

/** A filter that is on, in words, and the patch that takes it off. */
function onFilters(f, counts) {
  const m = menus(counts);
  // QA-111: no menu entry (the counts read was refused for time) falls through to the owner's word, never the code.
  const named = (list, v) => list.find((o) => o.value === v)?.label;
  const out = [];
  if (f.event) out.push({ label: stepName(f.event), patch: { event: '' } });
  if (f.didnt) out.push({ label: `but not ${stepName(f.didnt)}`, patch: { didnt: '' } });
  if (f.path.trim()) out.push({ label: `Page contains “${f.path.trim()}”`, patch: { path: '' } });
  if (f.channel) out.push({ label: named(m.channel, f.channel) || channelLabel(f.channel), patch: { channel: '' } });
  if (f.device) out.push({ label: deviceLabel(f.device), patch: { device: '' } });
  if (f.country) out.push({ label: countryName(f.country), patch: { country: '' } });
  if (f.replay) out.push({ label: 'Has a replay', patch: { replay: false } });
  return out;
}
export const activeFilters = onFilters;

const VIEW_DID = { converted: ['was a sale or lead', 'were a sale or lead'], error: ['had a page error', 'had a page error'], deadOrRage: ['had a click that did nothing', 'had a click that did nothing'] };

/** The no-match card: which filter to drop and how many visits that shows. */
export function noMatch(f, { counts, site, coversAll, days }) {
  const others = onFilters(f, counts);
  const covers = coversAll ? ` This range already covers all ${fullNumber(days)} days we have for ${site}.` : '';
  const viewN = f.view !== 'all' ? (counts?.views?.[f.view] ?? 0) : 0;
  if (f.view !== 'all' && others.length === 1 && viewN > 0) {
    const [one, many] = VIEW_DID[f.view];
    const it = viewN === 1 ? 'it' : 'them';
    return {
      title: 'No visits match both filters.',
      body: `${fullNumber(viewN)} ${viewN === 1 ? 'visit' : 'visits'} in this range ${viewN === 1 ? one : many}. Remove “${others[0].label}” to see ${it}.${covers}`,
      remove: { label: `Remove “${others[0].label}”`, patch: others[0].patch },
    };
  }
  const single = others.length + (f.view !== 'all' ? 1 : 0) === 1;
  return { title: single ? 'No visits match this filter.' : 'No visits match these filters.', body: covers.trim(), remove: null };
}
