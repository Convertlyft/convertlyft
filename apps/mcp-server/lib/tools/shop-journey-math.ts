/**
 * CVL-474: the arithmetic of the shop-journey reads, kept pure so every number is a function of the counts the
 * statements return (apps/web/shop-journey-sql.mjs) and nothing else. tests/shop-journey-math.test.ts holds each one.
 */
import { meetsFloor } from '../../../../packages/db/src/behaviour-rules';

const round = (n: number, places: number): number => Math.round(n * 10 ** places) / 10 ** places;
/** A share of `d`, to 4 places; null under the house floor (MIN_SAMPLE) or over nothing. */
export const shareOf = (n: number, d: number): number | null => (d > 0 && meetsFloor(d) ? round(n / d, 4) : null);

// ── The window one read may look through ─────────────────────────────────────

/**
 * How many of a window's most recent days one read may look through: `perDay` is the rows of each day, oldest
 * first, and the answer is the longest run ending on the last day whose rows sum to no more than `budget` (all of
 * them when the window fits; 0 when the last day alone is over). Counted day by day, never assumed even: a site that
 * started sending lately holds all its rows in the last few days.
 */
export function fitDays(perDay: readonly number[], budget: number): number {
  let sum = 0;
  for (let k = 0; k < perDay.length; k += 1) {
    sum += perDay[perDay.length - 1 - k]!;
    if (sum > budget) return k;
  }
  return perDay.length;
}

// ── The Poisson tail ──────────────────────────────────────────────────────────

const logSumExp = (terms: number[]): number => {
  const top = Math.max(...terms);
  return top === -Infinity ? -Infinity : top + Math.log(terms.reduce((s, t) => s + Math.exp(t - top), 0));
};

/**
 * For X ~ Poisson(expected): below = P(X ≤ observed), above = P(X ≥ observed). Summed in log space term by term
 * (log t(i) = log t(i-1) + log λ − log i), so a large expectation neither underflows nor loses the far tail.
 */
export function poissonTail(observed: number, expected: number): { below: number; above: number } {
  const k = Math.max(0, Math.floor(observed));
  if (expected <= 0) return { below: 1, above: k === 0 ? 1 : 0 };
  const logL = Math.log(expected);
  const low: number[] = [];
  let t = -expected;
  for (let i = 0; i <= k; i += 1) {
    if (i > 0) t += logL - Math.log(i);
    low.push(t);
  }
  // The upper tail from k: the terms fall once i passes λ; stop when one adds nothing at double precision.
  const high: number[] = [t];
  let u = t;
  for (let i = k + 1; ; i += 1) {
    u += logL - Math.log(i);
    high.push(u);
    if (i > expected && u < high[0]! - 40) break;
  }
  return { below: Math.min(1, Math.exp(logSumExp(low))), above: Math.min(1, Math.exp(logSumExp(high))) };
}

export type Tier = 'strong_below' | 'watch_below' | 'above';

/**
 * The ticket's tiers: strong_below (under a 1% chance of so few, with 5 or more expected), watch_below (under 5%,
 * 3 or more expected), above (under a 1% chance of so many). chance is the tail on the side the page fell, null
 * when it landed exactly on its expectation.
 */
export function tierOf(observed: number, expected: number): { chance: number | null; tier: Tier | null } {
  if (observed === expected) return { chance: null, tier: null };
  const tails = poissonTail(observed, expected);
  if (observed < expected) {
    const p = tails.below;
    const tier = p < 0.01 && expected >= 5 ? 'strong_below' : p < 0.05 && expected >= 3 ? 'watch_below' : null;
    return { chance: round(p, 4), tier };
  }
  return { chance: round(tails.above, 4), tier: tails.above < 0.01 ? 'above' : null };
}

// ── cvl_page_baselines ────────────────────────────────────────────────────────

export interface EntryRow { path: string; visits: number; converted: number }

export interface BaselinePage {
  path: string; type: string | null; visits: number; converted: number; rate: number | null;
  expected: number | null; chance: number | null; tier: Tier | null;
}

const TIER_ORDER: Record<string, number> = { strong_below: 0, watch_below: 1, above: 2 };

/** visits × the base's rate, to 2 places; null when the base is under the floor (it has no rate to expect from). */
const expectedOf = (visits: number, base: { visits: number; converted: number }): number | null =>
  meetsFloor(base.visits) ? round((visits * base.converted) / base.visits, 2) : null;

/** A page viewed anywhere in the visit, held against the whole site's rate as a landing page is against its type's. */
export function viewedAgainst(site: { visits: number; converted: number }, v: { visits: number; converted: number }) {
  const expected = expectedOf(v.visits, site);
  return { ...v, rate: shareOf(v.converted, v.visits), expected, ...(expected === null ? { chance: null, tier: null } : tierOf(v.converted, expected)) };
}

/**
 * One baseline per landing page type (sum of converted over sum of visits, every page of the type), then each page
 * with min_visits or more against its type: expected = visits × the type's rate, and its Poisson tier. A type under
 * the floor has no rate and judges none of its pages; a page with no type is listed and not judged. An empty path is
 * visits that recorded no landing page: untyped (never looked up: a path key reads '' as '/'), and not a page listed.
 */
export function pageBaselines(rows: readonly EntryRow[], typeOf: (path: string) => string | null, opts: { minVisits: number; type: string | null }) {
  const typed = rows.map((r) => ({ ...r, type: r.path === '' ? null : typeOf(r.path) }));
  const byType = new Map<string, { visits: number; converted: number; pages: number }>();
  const untyped = { pages: 0, visits: 0, converted: 0 };
  for (const r of typed) {
    const into = r.type === null ? untyped : byType.get(r.type) ?? byType.set(r.type, { visits: 0, converted: 0, pages: 0 }).get(r.type)!;
    into.visits += r.visits;
    into.converted += r.converted;
    if (r.path !== '') into.pages += 1;
  }
  const types = [...byType]
    .filter(([type]) => opts.type === null || type === opts.type)
    .map(([type, t]) => ({ type, visits: t.visits, converted: t.converted, pages: t.pages, rate: shareOf(t.converted, t.visits) }))
    .sort((a, b) => b.visits - a.visits || a.type.localeCompare(b.type));
  const pages: BaselinePage[] = typed
    .filter((r) => r.path !== '' && r.visits >= opts.minVisits && (opts.type === null || r.type === opts.type))
    .map((r) => {
      const t = r.type === null ? undefined : byType.get(r.type);
      const expected = t === undefined ? null : expectedOf(r.visits, t);
      const verdict = expected === null ? { chance: null, tier: null } : tierOf(r.converted, expected);
      return { path: r.path, type: r.type, visits: r.visits, converted: r.converted, rate: shareOf(r.converted, r.visits), expected, ...verdict };
    })
    .sort((a, b) => (TIER_ORDER[a.tier ?? ''] ?? 3) - (TIER_ORDER[b.tier ?? ''] ?? 3) || (a.chance ?? 1) - (b.chance ?? 1)
      || b.visits - a.visits || a.path.localeCompare(b.path));
  return { types, pages, untyped };
}

// ── cvl_checkout_values ───────────────────────────────────────────────────────

/** The widths an automatic bucket may take: 25, 50 or 100 for most currencies, wider for big-unit ones. */
const WIDTHS = [25, 50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000, 100_000];
/** The most buckets a currency gets; the last is open ("from … up"). */
export const MAX_BUCKETS = 20;
/** An automatic width puts the 90th-percentile cart within this many buckets. */
const P90_BUCKETS = 12;

/** The smallest width that puts the 90th-percentile value within P90_BUCKETS buckets. */
export function autoWidth(values: readonly number[]): number {
  if (values.length === 0) return WIDTHS[0]!;
  const sorted = [...values].sort((a, b) => a - b);
  const p90 = sorted[Math.max(0, Math.ceil(0.9 * sorted.length) - 1)]!;
  return WIDTHS.find((w) => p90 / w <= P90_BUCKETS) ?? WIDTHS.at(-1)!;
}

export interface ValueRow { currency: string | null; value: number | null; paid: boolean; ordered: boolean; visits: number }

const CURRENCY = /^[A-Z]{3}$/;

/** Per currency (most checkouts first): checkouts, payment submissions and orders per value bucket of `width` (or auto). */
export function bucketCheckouts(rows: readonly ValueRow[], width: number | null) {
  const byCurrency = new Map<string | null, ValueRow[]>();
  for (const r of rows) {
    const c = typeof r.currency === 'string' && CURRENCY.test(r.currency) ? r.currency : null;
    (byCurrency.get(c) ?? byCurrency.set(c, []).get(c)!).push(r);
  }
  return [...byCurrency].map(([currency, list]) => {
    const valued = list.filter((r) => typeof r.value === 'number' && r.value >= 0);
    const w = width ?? autoWidth(valued.flatMap((r) => Array<number>(r.visits).fill(r.value as number)));
    const cells = Array.from({ length: MAX_BUCKETS }, () => ({ checkouts: 0, paid: 0, orders: 0 }));
    let top = -1;
    for (const r of valued) {
      const i = Math.min(Math.floor((r.value as number) / w), MAX_BUCKETS - 1);
      cells[i]!.checkouts += r.visits;
      if (r.paid) cells[i]!.paid += r.visits;
      if (r.ordered) cells[i]!.orders += r.visits;
      top = Math.max(top, i);
    }
    const buckets = cells.slice(0, top + 1).map((c, i) => ({
      from: i * w,
      to: i === MAX_BUCKETS - 1 ? null : (i + 1) * w,
      ...c,
      payment_rate: shareOf(c.paid, c.checkouts),
      order_rate: shareOf(c.orders, c.checkouts),
    }));
    const sum = (k: 'visits') => list.reduce((s, r) => s + r[k], 0);
    return { currency, width: w, checkouts: sum('visits'), without_value: sum('visits') - valued.reduce((s, r) => s + r.visits, 0), buckets };
  }).sort((a, b) => b.checkouts - a.checkouts);
}

// ── cvl_site_search ───────────────────────────────────────────────────────────

/** The longest term shown. */
export const TERM_MAX = 60;
const EMAIL = /\S@\S/;
const URL_LIKE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|co|ae|uk|de|fr|es|it|nl|info|biz|shop|store|app|me|us|ca|au|in|sa)\b)/;
/* [removed when published: a note that named a real site or a private business detail] */
const LONG_NUMBER = /\p{Nd}{6,}/u;
/** A run of digits and phone separators; it is a phone number when it holds 7 or more digits. */
const DIGIT_RUN = /[+(]?\p{Nd}[\p{Nd}\s().-]*\p{Nd}/gu;

/**
 * The term as it may be shown, or null: lower-cased, trimmed, at most TERM_MAX characters, and never one shaped
 * like an email, a phone number, a web address or a 6+ digit number (an order, a card, an account).
 */
export function shownTerm(raw: string): string | null {
  const term = raw.trim().toLowerCase().slice(0, TERM_MAX).trim();
  if (term === '' || EMAIL.test(term) || URL_LIKE.test(term) || LONG_NUMBER.test(term)) return null;
  for (const run of term.match(DIGIT_RUN) ?? []) if (run.replace(/\P{Nd}/gu, '').length >= 7) return null;
  return term;
}

// ── cvl_traffic_breakdown ─────────────────────────────────────────────────────

export interface TrafficRow { k: string; visits: number; converted: number; new_visits: number; engaged_ms_median: number | null }

/**
 * Rows for one grouping, most visits first: hour lists 0–23 in order; any other group shows `limit` rows and folds
 * the rest into `other`. Rates, the new-visitor share and the median are null under the floor. An empty key is a
 * value the visit did not record (null).
 */
export function trafficRows(rows: readonly TrafficRow[], group: string, limit: number) {
  const shape = (r: TrafficRow) => ({
    key: r.k === '' ? null : r.k,
    visits: r.visits,
    converted: r.converted,
    rate: shareOf(r.converted, r.visits),
    new_share: shareOf(r.new_visits, r.visits),
    engaged_ms_median: meetsFloor(r.visits) && r.engaged_ms_median !== null ? Math.round(Number(r.engaged_ms_median)) : null,
  });
  if (group === 'hour') {
    const by = new Map(rows.map((r) => [r.k, r]));
    return { rows: Array.from({ length: 24 }, (_, h) => shape(by.get(String(h)) ?? { k: String(h), visits: 0, converted: 0, new_visits: 0, engaged_ms_median: null })), other: null };
  }
  const sorted = [...rows].sort((a, b) => b.visits - a.visits || a.k.localeCompare(b.k));
  const rest = sorted.slice(limit);
  return {
    rows: sorted.slice(0, limit).map(shape),
    other: rest.length === 0 ? null : {
      groups: rest.length,
      visits: rest.reduce((s, r) => s + r.visits, 0),
      converted: rest.reduce((s, r) => s + r.converted, 0),
      new_visits: rest.reduce((s, r) => s + r.new_visits, 0),
    },
  };
}

