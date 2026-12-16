// The Analytics page's numbers and sentences, redesigned (app audit 2026-09-30,
// 04-understand/analytics). Pure: every figure here comes from the /analytics
// payload the page already reads, and nothing is fetched or invented.
// Pinned by apps/web/tests/analytics-model.test.ts.
//
// Rates keep the shipped rule (analyticsPage.js formatRate, PR #361): a rate
// that is not zero never prints 0%, and 1 of 3,014 reads 0.03%.
import { formatRate, rateLabel } from './analyticsPage';
import { scrollFunnel } from './analyticsInsights';
import { COUNT_FLOOR, countPct } from '../../../count-compare.mjs';
import { dayLabel, fullNumber, shiftIso, span, tileNumber } from './homeFormat';
import { countsNoVisit, resultSplit } from './resultSplit';
import { zoneWords } from './reportZone';
import { ARCHIVE } from '../../../../../packages/db/src/owner-words';
import { ACTIONS, ATTRIBUTION, SOURCES, goalExample } from '../../../../../packages/db/src/owner-words';
import { purchaseWord } from './eventNames';
import { INSTALL_OWN_VISITS, INSTALL_OWN_VISITS_DETAIL, installLine } from '../../../../../packages/db/src/install-copy';

/** A rate or a delta from fewer visits than this is grey, and a delta gets no %. */
export const MIN_VISITS = 30;

const sum = (a) => (a ?? []).reduce((s, x) => s + (Number(x) || 0), 0);
const plural = (n, one, many) => (n === 1 ? one : many);
/** A share as the page prints rates: the shipped rule, so no share above 0 reads 0%. */
export const share = (part, whole) => (whole > 0 ? formatRate((part / whole) * 100) : '—');

/* [removed when published: a note that named a real site or a private business detail] */
export function duration(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return '—';
  const s = Math.round(Number(ms) / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

// ------------------------------------------------------------------ compare ---

/**
 * The neutral "was …" line under a figure when compare is on. The percentage
 * shows only when both periods have at least COUNT_FLOOR (Home's count rule, owner
 * 2026-10-19), so a move from 3 to 2 is never printed as "−33%". Deltas take no colour.
 */
export function wasLine(cur, prev) {
  if (prev == null) return null;
  const d = countPct(cur, prev);
  const pct = d == null ? '' : ` · ${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d)}%`;
  return `was ${fullNumber(prev)}${pct}`;
}

// ------------------------------------------------------------------- header ---

/**
 * The line under the h1. Dates and the site's zone always; how fresh the numbers are
 * once the read has answered ("19:32:09" reads "updated 19:32").
 */
/** @param {{ from: string, to: string, priorFrom?: string | null, priorTo?: string | null, at?: string | null, stale?: boolean }} p */
export function headerLine({ from, to, priorFrom = null, priorTo = null, at = null, stale = false }) {
  const dates = priorFrom ? `${span(from, to)} compared with ${span(priorFrom, priorTo)}` : span(from, to);
  return at ? `${dates}, ${zoneWords()} · ${freshness(at, stale)}` : `${dates}, ${zoneWords()}`;
}

/** CVL-832: /analytics may answer a too_slow read with the same window's last good answer, `stale: true` (server.mjs). */
export const STALE_WORDS = 'newer numbers took too long to load';
/** "updated 10:04", or for a stale answer "as of 10:04, newer numbers took too long to load": never presented as fresh. */
export const freshness = (at, stale = false) => (stale ? `as of ${String(at).slice(0, 5)}, ${STALE_WORDS}` : `updated ${String(at).slice(0, 5)}`);
/** The answer, unless it is refused or stale: for places that show no time (the window before, the traffic-mix band). */
export const freshData = (d) => (d && !d.refused && !d.stale ? d : null);

/** A range with no visits: one block, no tiles, charts or tables (OBS-16: never a caption of zeroes). */
export const emptyLine = (from, to) =>
  `No visits from ${dayLabel(from)} to ${dayLabel(to)} yet, so there’s nothing to break down. If your site had visitors in that time, the install check shows whether our tag is on your pages.`;

/** CVL-500: no visits in these dates, and the only events ever were the owner's own — the tag works. */
export const ownVisitsEmptyLine = (from, to) =>
  `No visits from ${dayLabel(from)} to ${dayLabel(to)} yet. ${installLine(INSTALL_OWN_VISITS, INSTALL_OWN_VISITS_DETAIL)}`;

/** QA-012: /analytics answered { refused: 'too_slow' } — the read ran past the database's time box. */
export const isRefused = (data) => Boolean(data?.refused);
// CVL-863: the sentence lives in homeFormat.js, so Home (the dashboard chunk) can say it without this module.
export { tooSlowLine } from './homeFormat';
/** The window before was refused for time: no comparison, and not because it was empty. */
export const priorTooSlowLine = (from, to) => `No comparison: ${span(from, to)} has too many visits to load quickly.`;
/** CVL-921 S16: the window before failed to load (not refused): said, never silently gone. */
export const COMPARE_FAILED_LINE = "Couldn't load the comparison. Reload to try again.";

/** CVL-582 S17c GATE 8 (review #1836 r3 HIGH 2): the window before was refused because it reaches an archived month
 *  ({refused: 'archived', months}); this range is fine, so the note says the comparison's sentence (ARCHIVE.comparison). */
export const priorArchivedLine = (months) =>
  ARCHIVE.comparison.replace('{months}', (months ?? []).map((m) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' })).join(', '));

/** Compare is on but there is no full window before this one to read. */
export const noCompareLine = (days, from) =>
  `No comparison: there are no ${days} days with data before ${dayLabel(from)}.`;

// -------------------------------------------------------------------- tiles ---

/**
 * The three tiles: visits, how many converted, and engaged time.
 * CVL-921 S5: on a site that is not a shop the result counts the ones with no visit to tie them to (/analytics
 * `unstitched`), as Home's tile and cvl_kpi do, and says its two parts (resultSplit.js). The rate stays the visits'
 * own, and "was" compares total with total: the window before carries its own count.
 * @param {any} data  the /analytics payload @param {any} [prior]  the window before's, when comparing
 * @param {string | null} [siteType]
 */
export function tilesModel(data, prior = null, siteType = null) {
  const sessions = data?.sessions ?? 0;
  const conv = sum((data?.channels ?? []).map((c) => c.conversions));
  const noVisit = (d) => (countsNoVisit(siteType) ? d?.unstitched?.orders ?? 0 : 0);
  const split = resultSplit(conv, noVisit(data), siteType);
  const total = conv + noVisit(data);
  const priorConv = prior ? sum((prior.channels ?? []).map((c) => c.conversions)) + noVisit(prior) : null;
  const engagedN = data?.engagedSessions ?? 0;
  const rate = sessions > 0 ? rateLabel(conv, sessions) : '—';
  return {
    visits: { value: tileNumber(sessions), full: fullNumber(sessions), was: prior ? wasLine(sessions, prior.sessions ?? 0) : null },
    converted: {
      value: tileNumber(total),
      full: fullNumber(total),
      rate,
      was: prior ? wasLine(total, priorConv) : null,
      split: split && {
        line: split.line,
        wide: `${fullNumber(conv)} from a visit (${rate} of visits), ${fullNumber(split.noVisit)} with no visit to tie to`,
        narrow: split.lead,
      },
    },
    engaged: {
      value: duration(data?.engagedMedianMs),
      caption: `median · ${fullNumber(engagedN)} ${plural(engagedN, 'visit', 'visits')} with activity`,
      was: prior && prior.engagedMedianMs != null ? `was ${duration(prior.engagedMedianMs)}` : null,
    },
    conv,
  };
}

/**
 * CVL-388 S7-2 follow-up (approved app-11's bottom band): the Traffic mix as one fact for another room — the source
 * that brings the biggest share of visits, with its count of the total. Null below MIN_VISITS or with no sources.
 */
export function mixAnswer(data, from = null, to = null) {
  const rows = data?.channels ?? [];
  const total = data?.sessions ?? 0;
  if (!(total >= MIN_VISITS) || rows.length === 0) return null;
  const visitsOf = (c) => c.sessions ?? 0;
  const top = [...rows].sort((a, b) => visitsOf(b) - visitsOf(a))[0];
  const pct = Math.round((visitsOf(top) / total) * 100);
  const n = fullNumber(visitsOf(top));
  const of = fullNumber(total);
  // CVL-498: the days it covers, when given (the SEO Overview's are Search Console's 28 days, not the last 28).
  const days = span(from, to);
  return { lead: channelName(top.channel), text: ` brings ${pct}% of your visits (${n} of ${of})${days ? `, ${days}` : ''}.` };
}

/**
 * S7-2 (Look C layer 1): Traffic's answer — the source that brought the most results (else visits), with its count of
 * the total, from the channels table and the tiles this room already shows. {lead, text} so the banner can mark the
 * source; null with too few visits to name one. words is the result's [one, many] (homeMetrics metricFor).
 */
/** @param {any} data @param {string[]} words @param {string | null} [siteType] */
export function trafficAnswer(data, words, siteType = null) {
  const rows = data?.channels ?? [];
  const conv = sum(rows.map((c) => c.conversions));
  const sessions = data?.sessions ?? 0;
  if (!(sessions > 0) || rows.length === 0) return null;
  // CVL-921 S6: "the most" is named only of at least COUNT_FLOOR (count-compare.mjs): of the results when there are
  // that many, else of the visits, else not at all ("brought the most sign-ups: 1 of 1" said nothing).
  const byResults = COUNT_FLOOR <= conv;
  if (!byResults && COUNT_FLOOR > sessions) return null;
  const visitsOf = (c) => c.sessions ?? 0;
  const n = byResults ? (c) => c.conversions ?? 0 : visitsOf;
  const ranked = [...rows].sort((a, b) => n(b) - n(a) || visitsOf(b) - visitsOf(a));
  // CVL-763 follow-up (UX review a1#4): a tie names every source that shares the most, never one of them.
  const tied = ranked.filter((c) => n(c) === n(ranked[0]));
  const names = tied.map((c) => channelName(c.channel));
  const lead = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  const what = byResults ? words[1] : 'visits';
  // CVL-921 S5: the channels split the results from a visit; beside a total that counts some with none, it says so.
  const fromVisit = byResults && countsNoVisit(siteType) && (data?.unstitched?.orders ?? 0) > 0 ? ' from a visit' : '';
  const of = `${fullNumber(byResults ? conv : sessions)}${fromVisit}`;
  const most = fullNumber(n(ranked[0]));
  return { lead, text: ` brought the most ${what}: ${most} of ${of}${names.length > 1 ? ' each' : ''}.` };
}

// ----------------------------------------------------------------- channels ---

// Plain names, and what each one means, from packages/tracker/src/channel.ts
// (the ladder) and apps/web/channel-sql.mjs (AI-tagged links read as AI chat,
// PR #361). `unknown` is live-sql.mjs's coalesce for a visit with no channel.
export const CHANNELS = {
  paid: [SOURCES.paid.label, SOURCES.paid.help],
  direct: [SOURCES.direct.label, SOURCES.direct.help],
  organic_search: [SOURCES.organic_search.label, SOURCES.organic_search.help],
  organic_shopping: [SOURCES.organic_shopping.label, SOURCES.organic_shopping.help],
  campaign: [SOURCES.campaign.label, SOURCES.campaign.help],
  referral: [SOURCES.referral.label, SOURCES.referral.help],
  social: [SOURCES.social.label, SOURCES.social.help],
  email: [SOURCES.email.label, SOURCES.email.help],
  llm_referral: [SOURCES.llm_referral.label, SOURCES.llm_referral.help],
  ai_referral: [SOURCES.ai_referral.label, SOURCES.ai_referral.help],
  // CVL-388 S15a: the two AI codes as Traffic's one source row (internals/sourcesModel.js toSources).
  ai_tools: [SOURCES.ai_tools.label, SOURCES.ai_tools.help],
  unknown: [SOURCES.unknown.label, SOURCES.unknown.help],
};
// QA-108/111: a visit or filter can carry a detail code (paid_social, organic_shopping…, channel-rules.ts); it reads in
// the owner's words too (ATTRIBUTION.channels), never as the code.
export const channelName = (code) => CHANNELS[code]?.[0] ?? ATTRIBUTION.channels[code] ?? code;

// CVL-388 S7-1: both AI codes say "AI tools (like ChatGPT)" (owner words), so Traffic listed it twice. One row
// holds both: a link in an AI answer (llm_referral) and a browser that said it was an AI tool (ai_referral).
const ROW_OF = { ai_referral: 'llm_referral' };
const AI_DEF = `${SOURCES.llm_referral.help} ${SOURCES.ai_referral.help.replace(/^Visits from/, 'Or from')}`;
function byRow(channels) {
  const rows = new Map();
  for (const c of channels ?? []) {
    const key = ROW_OF[c.channel] ?? c.channel;
    const had = rows.get(key);
    rows.set(key, had
      ? { ...had, sessions: (had.sessions ?? 0) + (c.sessions ?? 0), conversions: (had.conversions ?? 0) + (c.conversions ?? 0) }
      : { ...c, channel: key });
  }
  return rows;
}

/**
 * The Channels tab: one row per channel, highest visits first. With compare on,
 * a channel that had visits only in the window before keeps a row ("0 · was 1")
 * instead of vanishing. `share` sizes the pale bar against the top row.
 */
/** @param {any[]} channels @param {any[] | null} [prior] @returns {any[]} */
export function channelRows(channels, prior = null) {
  const cur = byRow(channels);
  const prev = prior ? byRow(prior) : null;
  const codes = [...new Set([...cur.keys(), ...(prev ? prev.keys() : [])])];
  const rows = codes.map((code) => {
    const c = cur.get(code);
    const visits = c?.sessions ?? 0;
    const conversions = c?.conversions ?? 0;
    const prevVisits = prev ? (prev.get(code)?.sessions ?? 0) : null;
    let def = code === 'llm_referral' ? AI_DEF : (CHANNELS[code]?.[1] ?? 'A channel we have no plain name for yet.');
    if (code === 'paid' && visits > 0) {
      def = `${def} ${fullNumber(c.withClickId ?? 0)} of these ${fullNumber(visits)} carried an ad click ID.`;
    }
    return {
      code,
      name: channelName(code),
      def,
      visits,
      conversions,
      rate: visits > 0 ? rateLabel(conversions, visits) : '—',
      few: visits > 0 && visits < MIN_VISITS,
      prevVisits,
      was: prev ? wasLine(visits, prevVisits) : null,
    };
  });
  rows.sort((a, b) => b.visits - a.visits || (b.prevVisits ?? 0) - (a.prevVisits ?? 0));
  const max = Math.max(1, ...rows.map((r) => r.visits));
  return rows.map((r) => ({ ...r, bar: r.visits / max }));
}

export const FEW_LINE = `Grey rates come from fewer than ${MIN_VISITS} visits, where one visit moves the rate by more than ${Math.floor(100 / MIN_VISITS)} points.`;

/** The amber note when nothing in the range converted, so every rate is 0%. */
/** @param {any} data @param {string} range @param {string | null} [siteType] */
export function noConversions(data, range, siteType = null) {
  if (!(data?.sessions > 0)) return null;
  if (sum((data.channels ?? []).map((c) => c.conversions)) > 0) return null;
  return [
    `No visit in ${range} was counted as converted, so every rate is 0%.`,
    `That can mean nobody reached your goal, or that the goal step isn’t reaching us, for example ${goalExample(siteType)} that finishes on a page we don’t track. We can’t tell which from here.`,
  ];
}

// ---------------------------------------------------------------- sources ---

/** A campaign cell: an all-digit ad ID of 12 or more digits shows its last 9. */
export function campaignLabel(c) {
  if (c == null || c === '') return null;
  const s = String(c);
  return /^\d{12,}$/.test(s) ? { text: `ID …${s.slice(-9)}`, full: s, id: true } : { text: s, full: s, id: false };
}

/**
 * The Sources and campaigns tab. `lead` is computed, never a fixed sentence: it
 * says how many visits had tags, and why that is more than the Other tagged
 * links row (that row holds only tagged visits no other channel claimed). The
 * read stops at 10 sources, so `rest` is the tagged visits past them.
 */
export function sourcesModel(data) {
  const utm = data?.utm ?? [];
  if (!utm.length) return null;
  const tagged = data.utmSessions ?? 0;
  const sessions = data.sessions ?? 0;
  const row = (data.channels ?? []).find((c) => c.channel === 'campaign');
  let why = '';
  if (!row) {
    why = ` None landed in ${SOURCES.campaign.label}, so Channels counts all of them in other rows.`;
  } else if (tagged > row.sessions) {
    const word = tagged - row.sessions > tagged / 2 ? 'Most' : 'Some';
    why = ` ${word} are counted in other rows of Channels, so this is more than the ${SOURCES.campaign.label} row (${fullNumber(row.sessions)}).`;
  }
  const rows = utm.map((u) => ({
    source: u.source,
    campaign: campaignLabel(u.campaign),
    visits: u.sessions,
    conversions: u.conversions,
    rate: rateLabel(u.conversions, u.sessions),
    few: u.sessions < MIN_VISITS,
  }));
  const rest = tagged - sum(utm.map((u) => u.sessions));
  return {
    lead: `${fullNumber(tagged)} of ${fullNumber(sessions)} visits (${share(tagged, sessions)}) had tags on their link.${why}`,
    rows,
    rest: rest > 0 ? rest : 0,
    anyFew: rows.some((r) => r.few),
  };
}

// ----------------------------------------------------------------- events ---

// What people did, in a fixed order; a group with nothing in it is hidden. Each
// row: [key, label, the noun its hover counts]. Off the list for good: Friction's
// job (dead, rage, dead swipe), the scroll card's, a repeat of video_play, page
// leaves and views, the technical keys, and forms (on Page detail, CVL-405).
export const EVENT_GROUPS = [
  ['Buying', [['add_to_cart', ACTIONS.add_to_cart, 'added to cart'], ['checkout_start', ACTIONS.checkout_start, 'started checkout'], ['payment_info', 'Entered payment details', 'entered payment details'], ['purchase', ACTIONS.purchase, 'bought']]],
  ['Contact', [['contact_click', ACTIONS.contact_click, 'tapped to get in touch']]],
  // D22: an email sign-up box is not a form.
  ['Email sign-up box', [['signup_seen', ACTIONS.signup_seen, 'times shown'], ['signup_joined', ACTIONS.signup_joined, 'joined'], ['signup_closed', ACTIONS.signup_closed, 'closed']]],
  ['Other', [['site_search', ACTIONS.site_search, 'searches'], ['video_play', 'Played a video', 'video plays'], ['outbound_click', 'Clicked a link to another site', 'clicks to other sites']]],
];
// CVL-405 + owner Q21 (grill 10-17): forms live on each page's Page detail (pages-sql.mjs `forms`), counted there by the
// same rule; Traffic lists them nowhere, Other included.
export const LEFT_OUT = ['dead_click', 'rageclick', 'dead_swipe', 'pageleave', 'scroll', 'video_pause', 'pageview', 'autocapture', 'bot_filtered', 'web_vitals', 'resource_error', 'exception', 'search_box', 'cart_button', 'signup_left',
  'form_start', 'form_submit', 'form_abandon'];

/**
 * The groups and rows to show. An event key we have no plain name for goes
 * under Other with `label: null`, so the page shows the key itself rather than
 * hiding it. With compare on, each row carries its "was …" line.
 */
/** @param {any[]} eventDaily @param {any} [prior] @returns {Array<{ name: string, rows: any[] }>} */
export function eventGroups(eventDaily, prior = null) {
  const byKey = new Map((eventDaily ?? []).map((e) => [e.key, e.daily ?? []]));
  const priorByKey = prior ? new Map((prior.eventDaily ?? []).map((e) => [e.key, e.daily ?? []])) : null;
  const known = new Set(EVENT_GROUPS.flatMap(([, list]) => list.map(([k]) => k)));
  const unknown = [...byKey.keys()].filter((k) => !known.has(k) && !LEFT_OUT.includes(k)).map((k) => [k, null, 'events']);
  const sold = purchaseWord();
  return EVENT_GROUPS.map(([name, list]) => [name, name === 'Other' ? [...list, ...unknown] : list])
    .map(([name, list]) => ({
      name: name === 'Buying' ? sold.group : name,
      rows: list
        .map(([key, label, noun]) => {
          const daily = byKey.get(key) ?? [];
          const total = sum(daily);
          const priorDaily = priorByKey ? (priorByKey.get(key) ?? []) : null;
          const words = key === 'purchase' ? { label: sold.name, noun: sold.did } : { label, noun };
          return { key, ...words, daily, total, priorDaily, was: priorDaily ? wasLine(total, sum(priorDaily)) : null };
        })
        .filter((r) => r.total > 0),
    }))
    .filter((g) => g.rows.length > 0);
}

const METHOD = { whatsapp: 'WhatsApp', tel: 'phone', mailto: 'email', other: 'other' };
const METHOD_TITLE = { whatsapp: 'WhatsApp', tel: 'Phone', mailto: 'Email', other: 'Other' };
export const methodName = (m) => METHOD_TITLE[m] ?? m;
/** "389 WhatsApp · 54 phone · 1 email", every method the payload counted. */
export const methodsLine = (methods) =>
  (methods ?? []).map((m) => `${fullNumber(m.n)} ${METHOD[m.method] ?? m.method}`).join(' · ');

/** What a top-N table holds of the whole count. */
export function holdLine(rows, total) {
  const n = (rows ?? []).length;
  const held = sum((rows ?? []).map((r) => r.n));
  if (total === 1) return 'This row holds the only click.';
  if (held >= total) return n === 1 ? `This row holds all ${fullNumber(total)} clicks.` : `These ${n} rows hold all ${fullNumber(total)} clicks.`;
  return `These ${n} rows hold ${fullNumber(held)} of the ${fullNumber(total)} clicks.`;
}

/** An outbound link as host + path + query, decoded, "www." dropped. */
export function linkLabel(href) {
  try {
    const u = new URL(href);
    const raw = `${u.host.replace(/^www\./, '')}${u.pathname === '/' ? '' : u.pathname}${u.search}`;
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  } catch {
    return String(href ?? '');
  }
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * purchase event, nothing converted). The page must not claim a sale.
 */
export function purchaseNote(daily, conversions, from) {
  const total = sum(daily);
  if (conversions > 0 || total === 0) return null;
  const day = dayLabel(shiftIso(from, (daily ?? []).findIndex((v) => v > 0)));
  const lead = total === 1
    ? `Recorded on ${day}, but not tied to any visit in this range, so it isn’t counted as converted above.`
    : `Recorded ${fullNumber(total)} times from ${day}, but none tied to a visit in this range, so none is counted as converted above.`;
  return [lead, purchaseWord().check].filter(Boolean).join(' ');
}

/** The day-by-day series an open row draws: date labels, and the window before when compare is on. */
/** @param {any} row @param {string} from @param {string | null} [priorFrom] */
export function seriesOf(row, from, priorFrom = null) {
  const labels = row.daily.map((_, i) => dayLabel(shiftIso(from, i)));
  const prevLabels = priorFrom ? row.daily.map((_, i) => dayLabel(shiftIso(priorFrom, i))) : null;
  const prev = row.priorDaily ? row.daily.map((_, i) => row.priorDaily[i] ?? 0) : null;
  return { labels, values: row.daily, prev, prevLabels };
}

// ----------------------------------------------------------------- scroll ---

/**
 * How far people scroll. The base is page views that got a quarter of the way
 * down (scroll events start there), and the card says so in the same breath.
 */
/** @param {any[]} scroll @param {number[]} pageviews @returns {{ lead: string, bars: any[], note: string } | null} */
export function scrollModel(scroll, pageviews) {
  const f = scrollFunnel(scroll);
  if (!f) return null;
  const pv = sum(pageviews);
  return {
    lead: `${fullNumber(f.reached)} of ${fullNumber(f.total)} page views (${share(f.reached, f.total)}) that got a quarter of the way down reached the bottom.`,
    bars: (scroll ?? []).map((s) => ({ depth: s.depth, n: s.n, ratio: s.n / f.total, share: share(s.n, f.total) })),
    note: `We only hear from a page once someone passes a quarter of the way down, so short pages and page views that stopped earlier aren’t here.${pv > 0 ? ` The site had ${fullNumber(pv)} page views in this range.` : ''}`,
  };
}
