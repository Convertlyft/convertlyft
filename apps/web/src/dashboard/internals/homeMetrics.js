// Home's one metric card, decided without a DOM (app audit 2026-09-30,
// 02-now/home). Pinned by apps/web/tests/home-metrics.test.ts.
//
// FITTED TO THE SHIPPED RANGE MODEL (PR #331). /summary reads the range picked
// and the same number of days just before it, and echoes what it read
// (`window`); Home's daily arrays run from `dataStart` to the window's end. So
// there is exactly one baseline on this page: the equal-length period before.
// The mockup's "Last 7 days ends yesterday" was an owner question, not shipped;
// the range here ends where /summary's does, and a day still counting is said
// to be one.
//
// COLOUR FOLLOWS MEANING, NOT DIRECTION (voice.md). Visits and Conversions: up
// is a win, down is a leak. From paid ads is never coloured — more or fewer ad
// visits is not good or bad on its own. A count shows its change when both periods have at
// [removed when published: a note that named a real site or a private business detail]
// shows both numbers ("9 vs 4"), never a percent. A rate needs COMPARE_FLOOR visits in both
// periods. Nothing before is an em dash with words.

import { patchDaily } from './data/calendar';
import { botVisits, daysBetween, idleVisits, dayLabel, fullNumber, ratePct, shiftIso, span, tileNumber, wholePct } from './homeFormat';
import { stepFinding, findingHref } from './homeLists';
import { formatRoute } from './route';
import { tagState } from './install-verify';
import { zoneWords } from './reportZone';
import { RESULTS, SOURCES, WHAT_COUNTS, aOrAn } from '../../../../../packages/db/src/owner-words';
import { openWhatCounts } from './whatCountsOpen';
import { COUNT_FLOOR, RATE_FLOOR } from '../../../count-compare.mjs';
import { METRICS, metricFor } from './homeMetricDefs';
import { rateText } from '../../../../../packages/db/src/rate-text';
import { countsNoVisit, resultSplit } from './resultSplit';

export const COMPARE_FLOOR = RATE_FLOOR;
/** A count's change shows when both periods have at least this many: one rule on every screen (count-compare.mjs). */
export { COUNT_FLOOR } from '../../../count-compare.mjs';

/** The tiles and their words, defined in homeMetricDefs.js. */
export { METRICS, metricFor } from './homeMetricDefs';

const SERIES = Object.fromEntries(Object.entries(METRICS).map(([k, m]) => [k, m.series]));

/** A rate, one decimal: 25.7%. */
export const rateOneDp = (r) => rateText(r);

/** The note under the result tile, in the site type's own word (#977 PRE-PASS: a shop read "a sale or enquiry"). */
/** @param {string | null} [siteType] */
export const conversionLimit = (siteType = null) =>
  `Counted when a visit reaches the step set up to count as ${aOrAn((RESULTS[siteType] ?? RESULTS.unknown).one)}. Home can’t show which step yet.`;

const plural = (n, one, many) => (n === 1 ? one : many);
const range = (a, b, n) => {
  const out = [];
  for (let i = Math.max(0, a); i <= Math.min(b, n - 1); i += 1) out.push(i);
  return out;
};

/**
 * The days on screen and the days before them, as indices into Home's daily
 * arrays. Null until /summary has answered with the window it read.
 * `compare` is the page's own toggle; Today never compares (a day that is not
 * over cannot be compared fairly with one that is).
 */
export function homePeriod(view, { rangeKey, compare, live }) {
  if (!view?.window?.from || !view.dataStart) return null;
  const patched = patchDaily(view.daily, live ?? null);
  // S10: the result rate per day, as a percentage (0 on a day with no visits; the tile's own figure is null then).
  const daily = { ...patched, resultRate: patched.sessions.map((s, i) => (s > 0 ? ((patched.conversions[i] ?? 0) / s) * 100 : 0)) };
  const n = daily.sessions.length;
  const dates = Array.from({ length: n }, (_, i) => shiftIso(view.dataStart, i));
  const { from, to } = view.window;
  const idx = (d) => daysBetween(view.dataStart, d);
  const cur = range(idx(from), idx(to), n);
  const days = cur.length;
  const prevFrom = shiftIso(from, -days);
  const prevTo = shiftIso(from, -1);
  const prevTracked = view.dataStart <= prevFrom;
  const isToday = rangeKey === 'today';
  return {
    daily,
    dates,
    from,
    to,
    cur,
    days,
    prevFrom,
    prevTo,
    prevTracked,
    prev: prevTracked ? range(idx(prevFrom), idx(prevTo), n) : [],
    today: view.today ?? null,
    firstDay: view.firstDay ?? null,
    isToday,
    single: from === to,
    // Today is not over, and Since <first day> has nothing before it.
    comparing: Boolean(compare) && !isToday && rangeKey !== 'live',
    purchase: view.purchase ?? null,
    estimated: view.estimated ?? [],
  };
}

// CVL-484: how a person first found the site, by the channel tile's series, in the came-back line's words.
// The carry-over (session-relabel.ts) credits the most recent visit with a source (not typed or bookmarked) in the past 90 days.
const CAME_BACK_HOW = {
  channelOrganic: 'search', channelPaid: 'an ad', channelSocial: 'social media', channelAi: 'an AI assistant',
  channelReferral: 'another website', channelEmail: 'an email', channelCampaign: 'a tagged link',
};
/**
 * CVL-484 (owner decision 2026-10-26, "Only this visit"): the line a channel tile's help adds when visits came back that
 * first came that way (they count as direct now). '' when there were none, on a tile with no channel of its own, or from
 * a server that does not send the count.
 */
export function cameBackLine(p, key) {
  const series = SERIES[key];
  const arr = p.daily.cameBack?.[series];
  if (!arr || !CAME_BACK_HOW[series]) return '';
  const n = p.cur.reduce((s, i) => s + (arr[i] ?? 0), 0);
  if (!n) return '';
  return `+${fullNumber(n)} ${n === 1 ? 'visit' : 'visits'} came back from people whose most recent visit with a source in the past 90 days came from ${CAME_BACK_HOW[series]}. They count in ${SOURCES.direct.label}.`;
}

const sumAt = (p, key, idxs) => idxs.reduce((s, i) => s + (p.daily[SERIES[key]][i] ?? 0), 0);
// A rate is the result over the visits of the same days, null when there were none (never 0%).
const rateAt = (p, idxs) => {
  const v = sumAt(p, 'sessions', idxs);
  return v > 0 ? sumAt(p, 'conversions', idxs) / v : null;
};
/**
 * The window's total, or null for a metric /summary gives no figure for (never a made-up 0).
 * CVL-879: on a site that is not a shop (Orders hidden, homeTiles.js) the result counts the ones with no visit too, as
 * cvl_kpi does. Only the count: the rate and the period before are by visits.
 * @param {any} p @param {string} key @param {string | null} [siteType]
 */
export const tileValue = (p, key, siteType = null) =>
  key === 'orders' ? ordersOf(p) : METRICS[key].rate ? rateAt(p, p.cur) : sumAt(p, key, p.cur) + (key === 'conversions' ? noVisitResults(p, siteType) : 0);
/** The results with no visit a non-shop's result tile adds (/summary purchase.unstitched); 0 on a shop or an unknown type. */
const noVisitResults = (p, siteType) => (countsNoVisit(siteType) ? p.purchase?.unstitched?.orders ?? 0 : 0);
/** CVL-921 S5: the result tile's two parts, the visits that reached the result and the results with no visit; null with none of the second. */
/** @param {any} p @param {string | null} [siteType] */
export const homeSplit = (p, siteType = null) => resultSplit(sumAt(p, 'conversions', p.cur), noVisitResults(p, siteType), siteType);
/** The visits that ordered plus the orders with no visit (/summary purchase.unstitched): Home = cvl_kpi = the report. */
function ordersOf(p) {
  const n = p.purchase?.orders;
  return typeof n === 'number' ? n + (p.purchase.unstitched?.orders ?? 0) : null;
}
const prevValue = (p, key) => (METRICS[key].rate ? rateAt(p, p.prev) : sumAt(p, key, p.prev));

/**
 * The pill beside a tile's value, or null when there is none to show.
 * CVL-921 S5: the period before has no count of results with no visit, so beside a result that includes some the pill
 * compares the results from a visit, like with like, and says so.
 * @param {any} p @param {string} key @param {string | null} [siteType]
 */
export function deltaPill(p, key, siteType = null) {
  const pill = pillOf(p, key);
  if (key !== 'conversions' || !pill || pill.kind === 'none' || !homeSplit(p, siteType)) return pill;
  // The words are their own part (`prefix`): a phone shows the pill alone, the tile's line under it says the split.
  return { ...pill, prefix: pill.kind === 'few' ? 'from a visit:' : 'from a visit', aria: `from a visit: ${pill.aria}` };
}

function pillOf(p, key) {
  if (!p.comparing || !SERIES[key]) return null;
  const ps = span(p.prevFrom, p.prevTo);
  if (!p.prevTracked) {
    return { kind: 'none', text: '—', tone: 'neutral', aria: `No comparison: this site was added ${dayLabel(p.firstDay ?? p.dates[0])}` };
  }
  if (METRICS[key].rate) return ratePill(p, key, ps);
  const c = tileValue(p, key);
  const prev = prevValue(p, key);
  if (prev === 0) {
    return { kind: 'none', text: '—', tone: 'neutral', aria: `No comparison: ${key === 'conversions' ? 'none' : '0'} on ${ps}` };
  }
  if (c < COUNT_FLOOR || prev < COUNT_FLOOR) {
    return {
      kind: 'few',
      text: `${fullNumber(c)} vs ${fullNumber(prev)}`,
      tone: 'neutral',
      aria: `${fullNumber(c)} against ${fullNumber(prev)} on ${ps}: too few to compare`,
    };
  }
  const pct = Math.round(Math.abs((c - prev) / prev) * 100);
  const dir = pct === 0 ? 'level' : c > prev ? 'up' : 'down';
  const tone = METRICS[key].neutral || pct === 0 ? 'neutral' : c > prev ? 'win' : 'warn';
  const arrow = pct === 0 ? '→' : c > prev ? '↑' : '↓';
  return { kind: 'delta', text: `${arrow} ${pct}%`, tone, aria: `${dir} ${pct}% from ${fullNumber(prev)} on ${ps}` };
}

// A rate moves in percentage points, and only when both periods had enough visits to say so.
function ratePill(p, key, ps) {
  const [cv, pv] = [sumAt(p, 'sessions', p.cur), sumAt(p, 'sessions', p.prev)];
  const [c, prev] = [tileValue(p, key), prevValue(p, key)];
  if (c === null || prev === null) return { kind: 'none', text: '—', tone: 'neutral', aria: `No comparison: no visits on ${ps}` };
  if (cv < COMPARE_FLOOR || pv < COMPARE_FLOOR) {
    return { kind: 'few', text: 'too few to compare', tone: 'neutral', aria: `Too few visits to compare: ${fullNumber(cv)} against ${fullNumber(pv)} on ${ps}` };
  }
  const pp = Math.round((c - prev) * 1000) / 10;
  const arrow = pp === 0 ? '→' : pp > 0 ? '↑' : '↓';
  const tone = pp === 0 ? 'neutral' : pp > 0 ? 'win' : 'warn';
  return { kind: 'delta', text: `${arrow} ${Math.abs(pp)} ${Math.abs(pp) === 1 ? 'point' : 'points'}`, tone, aria: `${pp === 0 ? 'level' : pp > 0 ? 'up' : 'down'} ${Math.abs(pp)} points from ${rateOneDp(prev)} on ${ps}` };
}

/**
 * What a tile's share or rate says about these days alone. CVL-921 S5: a result that includes some with no visit says its two parts.
 * @param {any} p @param {string} key @param {string | null} [siteType]
 */
export function tileLead(p, key, siteType = null) {
  const split = key === 'conversions' ? homeSplit(p, siteType) : null;
  if (split) return split.lead;
  if (METRICS[key].rate) {
    const v = sumAt(p, 'sessions', p.cur);
    return v > 0 ? `${tileNumber(sumAt(p, 'conversions', p.cur))} of ${tileNumber(v)} visits` : '';
  }
  const c = tileValue(p, key);
  const v = tileValue(p, 'sessions');
  if (METRICS[key].share) return v > 0 && c > 0 ? `${wholePct(c / v)} of visits` : '';
  if (key === 'conversions') {
    if (v === 0) return '';
    return c > 0 ? `${ratePct(c / v)} of visits` : `0 of ${tileNumber(v)} visits`;
  }
  return '';
}

/**
 * The caption under a tile: `wide` at a desk, `narrow` on a phone.
 * CVL-879: a non-shop's result names the ones with no visit it counts (tileValue), in the words Orders uses.
 * @param {any} p @param {string} key @param {string | null} [siteType]
 */
export function tileCaption(p, key, siteType = null) {
  const cap = captionOf(p, key);
  const n = key === 'conversions' ? noVisitResults(p, siteType) : 0;
  if (!n) return cap;
  return { wide: [`incl. ${tileNumber(n)} with no visit to tie ${n === 1 ? 'it' : 'them'} to`, cap.wide].filter(Boolean).join(' · '), narrow: cap.narrow };
}

function captionOf(p, key) {
  // Orders: the ones with no visit, said apart (they are in the count, not in any rate).
  if (key === 'orders') {
    const u = p.purchase?.unstitched;
    // CVL-921 S19: an order count read from a sketch says so.
    if (!u?.orders) return p.estimated?.includes('purchase.orders') ? { wide: 'estimated', narrow: 'estimated' } : { wide: '', narrow: '' };
    const draft = u.draft ? ` (${u.draft === u.orders ? (u.orders === 1 ? 'a Shopify draft order' : 'all Shopify draft orders') : `${tileNumber(u.draft)} of them ${u.draft === 1 ? 'a Shopify draft order' : 'Shopify draft orders'}`})` : '';
    return { wide: `incl. ${tileNumber(u.orders)} with no visit to tie ${u.orders === 1 ? 'it' : 'them'} to${draft}`, narrow: `${tileNumber(u.orders)} with no visit` };
  }
  // A metric with no day-by-day figures has no period before to caption.
  if (!SERIES[key]) return { wide: '', narrow: '' };
  const first = tileLead(p, key);
  const join = (...parts) => parts.filter(Boolean).join(' · ');
  if (p.isToday) {
    // Yesterday is the day before the window; /summary read it as the period before.
    const y = p.prev.length ? prevValue(p, key) : null;
    const yv = y === null ? '—' : tileNumber(y);
    return { wide: key === 'sessions' ? `Yesterday, full day: ${yv}` : join(first, `Yesterday: ${yv}`), narrow: `Yesterday: ${yv}` };
  }
  if (!p.comparing) return { wide: first, narrow: '' };
  const ps = span(p.prevFrom, p.prevTo);
  if (!p.prevTracked) return { wide: join(first, `no full ${ps} to compare with`), narrow: 'nothing before' };
  const prev = prevValue(p, key);
  if (METRICS[key].rate) {
    return prev === null ? { wide: join(first, `no visits on ${ps}`), narrow: 'none before' } : { wide: join(first, `${rateOneDp(prev)} on ${ps}`), narrow: `${rateOneDp(prev)} before` };
  }
  if (key === 'conversions' && prev === 0) return { wide: join(first, `none on ${ps}`), narrow: 'none before' };
  const pv = prevValue(p, 'sessions');
  const rate = key === 'conversions' && pv > 0 ? ` (${ratePct(prev / pv)})` : '';
  return { wide: join(first, `${tileNumber(prev)} on ${ps}${rate}`), narrow: `${tileNumber(prev)} before` };
}

/**
 * CVL-921 S4 (owner ruling 15 Nov): the site's result step never had an event, in this window or before it. A fact
 * /summary reads (purchase.lastOrderDay, the last day any event landed on the step; null when none ever did), not the
 * configuration: every site has the step by default. False when /summary does not say.
 * @param {any} p  homePeriod()
 */
export function neverResult(p) {
  if (p?.purchase?.mapped !== true || typeof p.purchase.lastOrderDay === 'string') return false;
  return ordersOf(p) === 0 && sumAt(p, 'conversions', p.cur) === 0;
}
/** On a site of a known type that is not a shop, a result that never arrived is "not set up", never a zero. */
/** @param {any} p @param {string | null} [siteType] */
export const resultNotSetUp = (p, siteType = null) => Boolean(siteType) && siteType !== 'shop' && siteType !== 'unknown' && neverResult(p);
const resultWord = (siteType) => (RESULTS[siteType] ?? RESULTS.unknown).one;
/** The words of the two result tiles while that holds (homeTiles.js). */
/** @param {string | null} [siteType] */
export const notSetUpReason = (siteType = null) => `Results not set up yet — no ${resultWord(siteType)} has ever reached us from this site.`;

// A shop: what is known (nothing ever arrived) and the step for its platform. No advice on where buyers stop: with
// no purchase arriving, none can be seen. The Shopify script is Install's own (install-logic.js shopifyPastes); the
// call is the tag's conversion API (packages/tracker track()).
const neverPurchaseNote = (v, when, ws) => [
  { text: `We have never received a purchase from this site, so no order can be counted. No orders were recorded ${when}, out of ${fullNumber(v)} ${plural(v, 'visit', 'visits')}. On Shopify, add the purchase script from ` },
  { text: 'Install', href: `#/install?ws=${ws}` },
  { text: '. On your own checkout, call convertlyft.track(\'purchase\', { order_id, value, currency }) on the order-confirmation page.' },
];
// Any other site: the step is the "What counts as your result?" panel, which opens from this note (CVL-921 S10). The
// server send with the site's secret key, and asking support for it, is gone from here (owner, 30 Nov, CVL-1050).
const notSetUpNote = (v, when, siteType) => {
  const one = resultWord(siteType);
  return [{
    text: `Results not set up yet: no ${one} has ever reached us from this site, so there is no ${one} rate to show, not a rate of zero. ${fullNumber(v)} ${plural(v, 'visit', 'visits')} ${when}. `,
  }, { text: WHAT_COUNTS.open, onClick: openWhatCounts }]; // owner Q-S10 A: the panel opens from this note
};

/**
 * NO SALES, SAID PLAINLY (critic.fix.json build notes). The trigger is the
 * workspace's purchase stage being mapped, no conversion and at least one visit
 * — and the sentence "no orders" is backed by the order count itself
 * (/summary `purchase.orders`), never inferred from the broader goal flag.
 * Returns the note as text parts, a part with `href` being a link; null when
 * any of it does not hold, including a /summary that does not say.
 * @param {any} p  homePeriod()
 * @param {{ ws: string, cards?: Array<any>, siteType?: string | null }} opts  the feed's cards, for the step finding;
 *   the site's type: a shop only (CVL-571). The purchase stage exists on every site by default and proves nothing
 *   about sign-ups or enquiries (monday-blocks.ts), so any other type, or a type not known yet, gets no note.
 */
export function noSalesNote(p, { ws, cards = [], siteType = null }) {
  const v = tileValue(p, 'sessions');
  const when = p.isToday ? 'so far today' : p.single ? `on ${dayLabel(p.from)}` : `in ${span(p.from, p.to)}`;
  if (siteType !== 'shop') return v > 0 && resultNotSetUp(p, siteType) ? notSetUpNote(v, when, siteType) : null;
  if (p.purchase?.mapped !== true || tileValue(p, 'orders') !== 0 || tileValue(p, 'conversions') !== 0 || v <= 0) return null;
  if (neverResult(p)) return neverPurchaseNote(v, when, ws);
  // S14 (CVL-388): "tracking is on" was said from the configuration alone; a store whose purchase event broke read the
  // same. Set up, and the last order actually recorded, is what is known.
  const parts = [{ text: `Purchase tracking is set up; the last order was recorded on ${dayLabel(p.purchase.lastOrderDay)}. No orders were recorded ${when}, out of ${fullNumber(v)} ${plural(v, 'visit', 'visits')}.` }];
  // Under the floor the pills use, advice would be read off a handful of visits.
  if (v < COMPARE_FLOOR) return parts;
  const paid = tileValue(p, 'paid');
  const paidMost = paid * 2 >= v;
  parts.push({
    text: paidMost
      ? ` ${fullNumber(paid)} of them came from paid ads, so where people stop before ordering is worth checking. `
      : ' Where people stop before ordering is worth checking. ',
  });
  const step = stepFinding(cards);
  if (step) {
    parts.push({ text: `What to do found where people stop, seen ${dayLabel(step.detectedAt.slice(0, 10))}: ` });
    parts.push({ text: step.title, href: findingHref(ws, step) });
    parts.push({ text: '.' });
    return parts;
  }
  // Funnels has a date and a device filter and no channel filter
  // (FunnelPicker.jsx), so when the reason to look is ads, the link says so.
  parts.push({ text: 'Funnels', href: formatRoute({ page: 'funnels', ws }, {}) });
  parts.push({ text: paidMost ? ' shows each step for all visits, not paid ones alone.' : ' shows each step.' });
  return parts;
}

// The bar under the chart: these four add up to the visits (calendar.js channelOther).
const CHANNELS = [
  ['paid', SOURCES.paid.label],
  ['direct', SOURCES.direct.label],
  ['organic', SOURCES.organic_search.label],
  ['other', 'Everything else'],
];

/** Where these visits came from: counts and whole shares, and the days before in words. */
export function channelMix(p) {
  const total = tileValue(p, 'sessions');
  const segments = CHANNELS.map(([key, label]) => ({ key, label, n: tileValue(p, key) }))
    .filter((s) => s.n > 0)
    .map((s) => ({ ...s, share: wholePct(s.n / total) }));
  let before = null;
  if (p.comparing && p.prevTracked) {
    const words = CHANNELS.map(([key, label]) => ({ label, n: prevValue(p, key) }))
      .filter((s) => s.n > 0)
      .map((s) => `${s.label.toLowerCase()} ${fullNumber(s.n)}`);
    before = `${span(p.prevFrom, p.prevTo)}: ${words.length ? `${words.join(', ')}.` : 'no visits.'}`;
  }
  return { total, segments, before };
}

/**
 * The one chart under the tiles. A range of days is a line with the period
 * before dotted under it, by position; a single day is bars with the day before
 * it for context (that is what /summary read). A period that ends today says
 * today is still counting — its last slot is drawn dashed.
 */
/** @param {any} p @param {string} key @param {string | null} [siteType] */
export function chartModel(p, key, siteType = null) {
  const M = metricFor(key, siteType);
  if (!M.series || !Array.isArray(p.daily?.[M.series])) {
    return { mode: 'none', caption: M.chart, noun: M.noun, labels: [], values: [], prevValues: null, note: '', empty: `No daily chart for ${M.label} yet.` };
  }
  const at = (idxs) => idxs.map((i) => p.daily[M.series][i] ?? 0);
  const partialLast = p.today != null && p.to === p.today;
  if (p.single) {
    const idxs = [...p.prev, ...p.cur];
    const values = at(idxs);
    const before = p.prev.length;
    const context = before ? ` The ${before === 1 ? 'day' : `${before} days`} before ${before === 1 ? 'is' : 'are'} shown for context.` : '';
    return {
      mode: 'bars',
      caption: M.chart,
      noun: M.noun,
      labels: idxs.map((i) => dayLabel(p.dates[i])),
      dates: idxs.map((i) => p.dates[i]),
      values,
      prevValues: null,
      partialLast,
      note: `${partialLast ? 'Today is still counting.' : `${dayLabel(p.to)} is the last bar.`}${context}`,
      empty: values.every((x) => x === 0) ? `No ${M.noun[1]} in these days.` : null,
    };
  }
  const values = at(p.cur);
  const withPrev = p.comparing && p.prevTracked;
  const prevValues = withPrev ? at(p.prev) : null;
  const notes = [];
  if (p.comparing && !p.prevTracked) {
    notes.push(`No dotted line: this site was added ${dayLabel(p.firstDay ?? p.dates[0])}, so there is no full ${span(p.prevFrom, p.prevTo)} to compare with.`);
  }
  if (partialLast) notes.push(`${dayLabel(p.to)} is still counting.`);
  const all = [...values, ...(prevValues ?? [])];
  return {
    mode: 'line',
    caption: M.chart,
    noun: M.noun,
    labels: p.cur.map((i) => dayLabel(p.dates[i])),
    dates: p.cur.map((i) => p.dates[i]),
    values,
    prevValues,
    prevLabels: withPrev ? p.prev.map((i) => dayLabel(p.dates[i])) : null,
    prevDates: withPrev ? p.prev.map((i) => p.dates[i]) : null,
    curName: `${span(p.from, p.to)}, ${p.to.slice(0, 4)}`,
    prevName: withPrev ? `${span(p.prevFrom, p.prevTo)}, ${p.prevTo.slice(0, 4)}` : '',
    partialLast,
    note: notes.join(' '),
    empty: all.every((x) => x === 0) ? `No ${M.noun[1]} in ${withPrev ? 'either period' : 'these days'}.` : null,
  };
}

/**
 * What Home's period button and compare control say (the shell header, and the
 * row on top of Home at phone width). `from`/`to` are the dates /summary read,
 * or the calendar's before it answers. Today and a custom range already name
 * their dates in the range label, so they get no coverage.
 */
export function controlLabels({ rangeKey, from, to }) {
  const known = Boolean(from && to);
  const days = known ? daysBetween(from, to) + 1 : 0;
  const prevSpan = known ? span(shiftIso(from, -days), shiftIso(from, -1)) : '';
  let disabledWhy = null;
  if (rangeKey === 'today') disabledWhy = 'A day that isn’t over can’t be compared fairly. Pick Yesterday to compare full days.';
  if (rangeKey === 'live') disabledWhy = 'Since the day this site was added, there is nothing before it to compare with.';
  return {
    coverage: known && rangeKey !== 'today' && rangeKey !== 'custom' ? span(from, to) : null,
    compareLabel: `compared to ${prevSpan || 'the days before'}`,
    compareShort: `vs ${prevSpan || 'the days before'}`,
    prevName: days === 1 ? 'The day before' : `Previous ${fullNumber(days)} days`,
    prevSpan,
    disabledWhy,
  };
}

/**
 * Which Home to show. A site that has never sent anything is the first day,
 * whatever /summary answered — install-verify is the read that knows. Otherwise
 * /summary decides: loading, failed, or the numbers. An install read that failed
 * or has not answered never hides numbers that did arrive.
 */
export function homeState({ summaryStatus, verify }) {
  // CVL-500: no visitor ever is still the first day, own visits or not — reports leave them out.
  if (tagState(verify) !== null && verify.last_event_at == null) return 'first-day';
  if (summaryStatus === 'failed') return 'failed';
  if (summaryStatus === 'refused') return 'refused';
  if (summaryStatus === 'loading') return 'loading';
  return 'ready';
}

/**
 * The line under the site's name: how fresh, today so far, and what is left out.
 * @param {{ state?: string, view?: any, period?: any, live?: any, liveStale?: boolean, siteType?: string | null, bots?: number | null, idle?: number | null }} input
 */
export function freshness({ state = 'ready', view, period, live, liveStale, siteType = null, bots = null, idle = null }) {
  if (state === 'loading') return ['Loading your numbers…'];
  if (state === 'failed') return ['Couldn’t update just now'];
  if (state === 'refused') return []; // the range's own sentence says it (MainGrid)
  if (state === 'first-day') return ['No visits yet'];
  // CVL-921 S11: and how many likely bots, once the /bots read has answered.
  const tail = [botVisits(bots) ? `Internal visits and ${botVisits(bots)} left out` : 'Internal visits left out', ...(idleVisits(idle) ? [`${idleVisits(idle)} counted`] : [])]; // CVL-926: idle stay counted
  if (period?.isToday && live?.at) {
    const hm = String(live.at).slice(0, 5);
    return [liveStale ? `Live updates paused, showing ${hm}. Retrying.` : `Live · updated ${hm} ${zoneWords()}`, ...tail];
  }
  const parts = [];
  if (view?.at) parts.push(`Updated ${view.today ? `${dayLabel(view.today)}, ` : ''}${String(view.at).slice(0, 5)} ${zoneWords()}`);
  if (period?.isToday && liveStale) parts.push('Live updates paused. Retrying.');
  if (period && !period.isToday && period.today && period.to === period.today) {
    const i = period.cur[period.cur.length - 1];
    const v = period.daily.sessions[i] ?? 0;
    const c = period.daily.conversions[i] ?? 0;
    // #977 PRE-PASS: the result in the site type's word ("32 sales"), never "conversions".
    const w = RESULTS[siteType] ?? RESULTS.unknown;
    // CVL-921 S4: no result count while the result is not set up (resultNotSetUp), never "0 enquiries".
    parts.push(`Today so far: ${fullNumber(v)} ${plural(v, 'visit', 'visits')}${v && !resultNotSetUp(period, siteType) ? `, ${fullNumber(c)} ${plural(c, w.one, w.many)}` : ''}`);
  }
  parts.push(...tail);
  return parts;
}
