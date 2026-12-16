/**
 * PATHS GROUPED BY PAGE TYPE, PURE (Page types epic, slice PT11). What the Paths page draws from the
 * /page-types-report payload (apps/web/page-types-sql.mjs): the grouped rows with their shares, the
 * coverage line and a path row's type. No fetch, no React; apps/web/tests/paths-by-type.test.ts pins
 * it. Every word is pageTypesCopy.js; every number is the payload's.
 */
import {
  ALL_TYPES, ALL_VIEWS_TYPED, COVERAGE_HEADING, EVERY_PAGE, NOT_SORTED_TITLE, NOUN_VIEWS, NOUN_VISITS, NO_VIEWS_CAPTION,
  STATUS_WORDS, TOP_LINK, UNDER_ONE_PCT, UNDER_ONE_VIEWS, byTypeCaption, conversionsOf, coverageCaption, coverageSplitLine,
  coverageViewsLine, inCustomLine, needsYouRowLine, notSortedRowLine, ofTotal, pageTypeName, sharePct, typeMixLine, underParent,
} from './pageTypesCopy';
import { TYPE_ORDER, headlineOf, stateOf } from './pageTypesPage';
import { pct, rangeText } from './pathsPage';

const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const count = (x) => num(x).toLocaleString('en-US');

/** A floored share of `total`, never rounded up into a claim; "under 1%" above zero; null without a total. */
export function shareOf(x, total) {
  if (!(num(total) > 0)) return null;
  const pct = Math.floor((num(x) * 100) / num(total));
  return pct === 0 && num(x) > 0 ? UNDER_ONE_PCT : sharePct(pct);
}

/** One figure of a row: the count, its share of the site's total, and both said in full. */
export function figureOf(x, total, noun) {
  const share = shareOf(x, total);
  return { n: count(x), share, title: share == null ? null : ofTotal(num(x), num(total), noun) };
}

/* [removed when published: a note that named a real site or a private business detail] */
export function conversionsFigure(x, visits) {
  return { n: count(x), of: conversionsOf(num(x), num(visits)), rate: num(visits) > 0 ? pct(num(x) / num(visits)) : null };
}

const rank = (g) => (g.group === 'needs_you' ? 1 : g.group === 'not_sorted' ? 2 : 0);
const byViews = (a, b) => rank(a) - rank(b) || num(b.pageviews) - num(a.pageviews) || num(b.sessions) - num(a.sessions)
  || TYPE_ORDER.indexOf(a.group) - TYPE_ORDER.indexOf(b.group);

function nameAndLine(g) {
  if (g.group === 'needs_you') return { name: STATUS_WORDS.needs_you, line: needsYouRowLine(num(g.pages)), lane: true };
  if (g.group === 'not_sorted') return { name: NOT_SORTED_TITLE, line: notSortedRowLine(num(g.pages), num(g.seenInVisitsOnly)), lane: false };
  // PT24: one of your own types, named, with the built-in type it sits under.
  if (g.customType?.name) {
    return { name: g.customType.name, line: `${underParent(g.customType.parent)} · ${typeMixLine(num(g.pages), num(g.confirmed), num(g.estimated))}`, lane: false };
  }
  const name = pageTypeName(g.group);
  return name ? { name, line: typeMixLine(num(g.pages), num(g.confirmed), num(g.estimated)), lane: false } : null;
}

/**
 * The grouped table: each page type (most viewed first), then Needs you, then Not sorted yet; each
 * figure with its share of the site's total over the same dates; the total row; the caption that says
 * the dates and the denominators.
 */
export function byTypeModel(data) {
  const t = data?.totals ?? {};
  // [removed when published: a note that named a real site or a private business detail]
  // is a row even with no pages of its own in these dates (its figures are then 0, as they are).
  /** @type {Array<Record<string, any>>} */
  const groups = (data?.groups ?? []).map((/** @type {Record<string, any>} */ g) => ({ ...g }));
  for (const c of groups.filter((g) => g.customType?.parent)) {
    let parent = groups.find((g) => g.group === c.customType.parent);
    if (!parent) {
      parent = { group: c.customType.parent, pages: 0, confirmed: 0, estimated: 0, pageviews: 0, sessions: 0, conversions: 0 };
      groups.push(parent);
    }
    parent.children = [...(parent.children ?? []), { id: c.customType.id, name: c.customType.name, pages: num(c.pages) }];
  }
  const rows = groups.sort(byViews).flatMap((g) => {
    const said = nameAndLine(g);
    if (!said) return [];
    return [{
      group: g.group, ...said, ...(g.children ? { children: g.children, childLines: g.children.map((c) => inCustomLine(c.pages, c.name)) } : {}),
      // Products and categories: a way to their top list in Page types (PT12).
      top: Object.hasOwn(TOP_LINK, g.group) ? TOP_LINK[g.group] : null,
      counts: { pageviews: num(g.pageviews), sessions: num(g.sessions), conversions: num(g.conversions) },
      pageviews: figureOf(g.pageviews, t.pageviews, NOUN_VIEWS),
      sessions: figureOf(g.sessions, t.sessions, NOUN_VISITS),
      conversions: conversionsFigure(g.conversions, g.sessions),
    }];
  });
  return {
    rows,
    total: {
      name: ALL_TYPES, pageviews: { n: count(t.pageviews) }, sessions: { n: count(t.sessions) }, conversions: conversionsFigure(t.conversions, t.sessions),
      counts: { pageviews: num(t.pageviews), sessions: num(t.sessions), conversions: num(t.conversions) },
    },
    caption: byTypeCaption(rangeText(data?.window?.from, data?.window?.to), num(t.pageviews), num(t.sessions)),
  };
}

const TYPED = ['confirmed', 'estimated'];
const UNTYPED = ['needs_you', 'not_sorted'];

/**
 * `target` whole percents shared out over `keys` by largest remainder of their exact shares of `views`
 * (ties to the first), so the parts add up to the target exactly. A part with none gets none.
 */
function shareOut(byStatus, keys, views, target) {
  const exact = keys.map((k) => (num(byStatus[k]) * 100) / views);
  const out = exact.map(Math.floor);
  let left = target - out.reduce((a, b) => a + b, 0);
  const order = keys.map((_, i) => i).filter((i) => num(byStatus[keys[i]]) > 0)
    .sort((a, b) => (exact[b] - out[b]) - (exact[a] - out[a]) || a - b);
  for (let j = 0; left > 0 && order.length > 0; j += 1, left -= 1) out[order[j % order.length]] += 1;
  return out;
}

/**
 * The coverage block, under its own heading: the Page types room's headline figure — the same figures
 * and the same floor (headlineOf) — said in page views, which is what the room counts (on Paths
 * "visits" are visits that started on a page). Then, once the site is read and has page views, the
 * split by status, shared out so Confirmed + Estimated is the headline and the four make 100.
 */
export function coverageOf(cov) {
  const h = headlineOf(cov);
  const views = num(cov?.views);
  if (stateOf(cov) !== 'ready') return { heading: COVERAGE_HEADING, text: h.text, split: null, caption: null };
  if (!(views > 0)) return { heading: COVERAGE_HEADING, text: h.text, split: null, caption: NO_VIEWS_CAPTION };
  const typed = num(cov.typedViews);
  const c = cov.counts ?? {};
  const floor = Math.floor((typed * 100) / views);
  let text = coverageViewsLine(floor);
  if (c.needs_you === 0 && c.not_sorted === 0 && c.pages > 0) text = EVERY_PAGE;
  else if (typed >= views) text = ALL_VIEWS_TYPED;
  else if (floor === 0) text = typed > 0 ? UNDER_ONE_VIEWS : coverageViewsLine(0);
  let split = null;
  if (cov.byStatus) {
    const head = typed >= views ? 100 : floor;
    const parts = [...shareOut(cov.byStatus, TYPED, views, head), ...shareOut(cov.byStatus, UNTYPED, views, 100 - head)];
    split = coverageSplitLine([...TYPED, ...UNTYPED].map((s, i) => [s, parts[i] === 0 && num(cov.byStatus[s]) > 0 ? UNDER_ONE_PCT : sharePct(parts[i])]));
  }
  return { heading: COVERAGE_HEADING, text, split, caption: coverageCaption(cov.window, views) };
}
