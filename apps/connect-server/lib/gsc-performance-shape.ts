/**
 * Search Console depth (SEO wave 4, unit C) — the pure half of
 * GET /connect/google_search_console/performance.
 *
 * WHICH ANSWER COMES FROM WHERE. The daily capture (`gsc_page_day`, page × day,
 * no device and no country) holds everything Google keeps for a property once
 * its backfill is done. So:
 *   - no device or country filter, and the copy covers the period → the copy;
 *   - a device or country filter → Google, live: the copy has no such split;
 *   - the copy does not cover the period → Google only when the owner asked
 *     for these dates (`live=1`); a page being opened never asks Google.
 *
 * Everything here is page-basis (summed over Google's page rows), the same
 * basis as the copy, so a stored period and a live period compare fairly.
 */

export const GSC_DEVICES = ['DESKTOP', 'MOBILE', 'TABLET'] as const;
export type GscDevice = (typeof GSC_DEVICES)[number];

/** The preset windows, in days. */
export const GSC_RANGES = [7, 28, 90] as const;

/** Rows a page read sends back, most impressions first. The totals are always
 *  over every row; only the table is cut. Keeps the answer far under 2 MB. */
export const GSC_PAGE_LIMIT = 500;
/** Search terms per read. Google anonymises and truncates these anyway. */
export const GSC_QUERY_LIMIT = 1000;
/** Countries per read: there are fewer than 250. */
export const GSC_COUNTRY_LIMIT = 250;
/** The longest window anyone may ask for: Google keeps sixteen months. */
export const GSC_MAX_DAYS = 366;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export interface Period { from: string; to: string }
export interface Totals { clicks: number; impressions: number; ctr: number; position: number }
export interface GscFilters { device: GscDevice | null; country: string | null }

const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const ms = (day: string): number => Date.parse(`${day}T00:00:00Z`);

export function addDays(day: string, n: number): string {
  return iso(ms(day) + n * DAY_MS);
}

export function periodDays(p: Period): number {
  return Math.round((ms(p.to) - ms(p.from)) / DAY_MS) + 1;
}

/** A from/to pair the route will accept: real dates, in order, at most a year. */
export function validPeriod(from: string, to: string): boolean {
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) return false;
  const f = ms(from);
  const t = ms(to);
  return !Number.isNaN(f) && !Number.isNaN(t) && f <= t && (t - f) / DAY_MS < GSC_MAX_DAYS;
}

/**
 * The window asked for. A preset ends on the last day the copy holds, so the
 * default view is always answered from the copy, never from Google; with no
 * copy yet it ends three days ago (Google finalises about two days late).
 * A custom window is taken as given.
 */
export function resolvePeriod(
  q: { range: string | null; from: string | null; to: string | null },
  coveredThrough: string | null,
  today: string,
): Period | null {
  if (q.from || q.to) return q.from && q.to && validPeriod(q.from, q.to) ? { from: q.from, to: q.to } : null;
  const days = Number(q.range ?? 28);
  if (!(GSC_RANGES as readonly number[]).includes(days)) return null;
  const to = coveredThrough ?? addDays(today, -3);
  return { from: addDays(to, -(days - 1)), to };
}

/** The same number of days immediately before. */
export function previousPeriod(p: Period): Period {
  const to = addDays(p.from, -1);
  return { from: addDays(to, -(periodDays(p) - 1)), to };
}

/** Device and country, checked. Country is Google's ISO 3166-1 alpha-3, lower case. */
export function parseFilters(device: string | null, country: string | null): GscFilters | null {
  const d = device ? device.toUpperCase() : null;
  const c = country ? country.toLowerCase() : null;
  if (d && !(GSC_DEVICES as readonly string[]).includes(d)) return null;
  if (c && !/^[a-z]{3}$/.test(c)) return null;
  return { device: d as GscDevice | null, country: c };
}

export const isFiltered = (f: GscFilters): boolean => Boolean(f.device || f.country);

/** Google's dimensionFilterGroups for the filters, or undefined for none. */
export function filterGroups(f: GscFilters): Array<{ filters: Array<{ dimension: string; operator: string; expression: string }> }> | undefined {
  const filters = [
    ...(f.device ? [{ dimension: 'device', operator: 'equals', expression: f.device }] : []),
    ...(f.country ? [{ dimension: 'country', operator: 'equals', expression: f.country }] : []),
  ];
  return filters.length ? [{ filters }] : undefined;
}

/** Does [covered.from, covered.through] hold every day of the period? */
export function covers(covered: { from: string; through: string } | null, p: Period): boolean {
  return Boolean(covered && covered.from <= p.from && covered.through >= p.to);
}

/** The part of the period the copy holds, or null for none of it. */
export function clampToCover(covered: { from: string; through: string } | null, p: Period): Period | null {
  if (!covered) return null;
  const from = p.from > covered.from ? p.from : covered.from;
  const to = p.to < covered.through ? p.to : covered.through;
  return from <= to ? { from, to } : null;
}

/**
 * Where one period is read from.
 *   'stored'  — the copy holds all of it, and no filter is on;
 *   'live'    — a filter is on, or the owner asked for dates the copy lacks;
 *   'clamped' — the copy holds only part of it and nobody asked Google;
 *   'none'    — the copy holds none of it and nobody asked Google.
 */
export function periodSource(
  p: Period,
  covered: { from: string; through: string } | null,
  filtered: boolean,
  liveAsked: boolean,
): 'stored' | 'live' | 'clamped' | 'none' {
  if (filtered) return 'live';
  if (covers(covered, p)) return 'stored';
  if (liveAsked) return 'live';
  return clampToCover(covered, p) ? 'clamped' : 'none';
}

/** Page-basis totals: impression-weighted position, 0 when nothing was shown. */
export function sumTotals(rows: Array<{ clicks: number; impressions: number; position: number }>): Totals {
  let clicks = 0;
  let impressions = 0;
  let weighted = 0;
  for (const r of rows) {
    clicks += r.clicks;
    impressions += r.impressions;
    weighted += r.position * r.impressions;
  }
  return { clicks, impressions, ctr: impressions > 0 ? clicks / impressions : 0, position: impressions > 0 ? weighted / impressions : 0 };
}

/** The table's rows: most impressions first, then most clicks, cut to `limit`. */
export function topRows<T extends { clicks: number; impressions: number }>(rows: T[], limit: number): T[] {
  return [...rows].sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks).slice(0, limit);
}
