/**
 * #5 (touch-ups 2026-10-11, migration 0271): what a run held back, and why a
 * row stopped being raised.
 *
 * "Too small to trust" used to count every dropped candidate whatever the
 * reason, and "Dropped off" read as fixed when it only meant "did not fire this
 * week". A run now stores its held-back candidates BY REASON, and each row it
 * stops raising carries its reason and what it reads now — so the page says
 * each owner-visible reason once, never a blended number, and nothing when it
 * is zero. Pure: the writes are in persist.ts.
 */

import type { Held } from './engine';

/** The owner-visible reasons (Q9). Everything else is an internal guard and
 *  is counted under `internal` for the log, never put in a sentence. */
export interface Breakdown {
  /** Tiers on: could not be told apart from chance. */
  chance: number;
  /** Tiers off or shadow: under the old confidence floor. */
  small: number;
  /** An impossible rate — our own numbers disagreed with each other. */
  disagreed: number;
  internal: number;
  /** Muted kinds, each with how many of its findings were held. */
  muted: Array<{ ruleId: string; surface: string | null; n: number }>;
  /** Checks that did not run this week. */
  failed: Array<{ ruleId: string; surface: string | null }>;
  /* [removed when published: a note that named a real site or a private business detail]
   * [removed when published: a note that named a real site or a private business detail] */
  visits: number | null;
  /** CVL-388: the held-back-for-chance finding closest to being shown — its own sample, `n` of `of` — the number
   *  that actually fell short. Null when no chance hold carried one (a run before this, or the old floor). */
  chanceBasis?: { n: number; of: number | null; unit: string | null } | null;
  /** #6: pages where leaving is expected (thank-you, confirmation, legal, a
   *  funnel's last step), whose exit findings were not raised. Absent at zero. */
  expected?: PageCount;
  /** #3/#6: crawled pages set aside because they look deliberate (cart,
   *  checkout, account, thank-you, search). Absent at zero. */
  deliberate?: PageCount;
  /** Crawl problems set aside because every blocked file is the site platform's
   *  own (ids). Absent at zero. */
  platform?: PageCount;
  /** PT13: Needs-you pages an exit finding was on, which no page type judged — their findings
   *  were left as they fired. The "N pages not counted — sort them →" line. Absent at zero. */
  notCounted?: PageCount;
}

/** Distinct pages, and the first `PAGE_CAP` of them for [Show them]. */
export interface PageCount {
  n: number;
  pages: string[];
}

export const PAGE_CAP = 50;

/** Holds that are about a page or a roll-up rather than a finding held back. */
const PAGE_HOLDS: ReadonlySet<Held['code']> = new Set(['expected_exit', 'deliberate', 'rolled_up']);

function pageCount(held: Held[], code: Held['code']): PageCount | undefined {
  const pages = [...new Set(held.filter((h) => h.code === code).map((h) => h.page ?? h.stableKey))].sort();
  return pages.length > 0 ? { n: pages.length, pages: pages.slice(0, PAGE_CAP) } : undefined;
}

export function breakdownOf(held: Held[], visits: number | null = null, notCounted: readonly string[] = []): Breakdown {
  const out: Breakdown = { chance: 0, small: 0, disagreed: 0, internal: 0, muted: [], failed: [], visits };
  for (const h of held) {
    if (h.code === 'chance' || h.code === 'small' || h.code === 'disagreed') {
      out[h.code] += 1;
      if (h.code === 'chance' && typeof h.n === 'number' && h.n >= 0 && (out.chanceBasis == null || h.n > out.chanceBasis.n)) {
        out.chanceBasis = { n: h.n, of: typeof h.of === 'number' ? h.of : null, unit: h.unit ?? null };
      }
    }
    else if (h.code === 'failed') out.failed.push({ ruleId: h.ruleId, surface: h.surface ?? null });
    else if (h.code === 'muted') {
      const seen = out.muted.find((m) => m.ruleId === h.ruleId);
      // The tiers-off path holds a muted rule as one `rule:*` row without
      // firing it, so it has no findings to count — it is listed with n 0.
      const n = h.stableKey.endsWith(':*') ? 0 : 1;
      if (seen) seen.n += n;
      else out.muted.push({ ruleId: h.ruleId, surface: h.surface ?? null, n });
    } else if (!PAGE_HOLDS.has(h.code)) out.internal += 1;
  }
  const expected = pageCount(held, 'expected_exit');
  const isPlatform = (h: Held) => h.platform === true;
  const deliberate = pageCount(held.filter((h) => !isPlatform(h)), 'deliberate');
  const platform = pageCount(held.filter(isPlatform), 'deliberate');
  if (expected) out.expected = expected;
  if (deliberate) out.deliberate = deliberate;
  if (platform) out.platform = platform;
  const unsorted = [...new Set(notCounted)].sort();
  if (unsorted.length > 0) out.notCounted = { n: unsorted.length, pages: unsorted.slice(0, PAGE_CAP) };
  return out;
}

/** The capped list behind the counts (`insight_runs.suppressed_detail`). */
export const DETAIL_CAP = 200;
export function detailOf(held: Held[]) {
  // Page holds go last, so a site with hundreds of set-aside pages never
  // crowds a chance, muted or failed reason out of the capped list.
  const ordered = [...held.filter((h) => !PAGE_HOLDS.has(h.code)), ...held.filter((h) => PAGE_HOLDS.has(h.code))];
  return ordered.slice(0, DETAIL_CAP).map((h) => ({
    ruleId: h.ruleId,
    stableKey: h.stableKey,
    code: h.code ?? 'refused',
    reason: h.reason,
    tier: h.tier ?? null,
    n: h.n ?? null,
    of: h.of ?? null,
    ...(h.page ? { page: h.page } : {}),
  }));
}

export type ResolvedReason =
  | 'chance' | 'muted' | 'disagreed' | 'below_bar' | 'not_measured' | 'did_not_fire' | 'expected' | 'rolled_up' | 'platform';

/** `of` is non-null exactly when `value` is a rate over `of`. `wasDays` and
 *  `nowDays` are the windows the two readings cover (null when unknown, as on
 *  a crawl fact), so a 28-day reading is never set beside a 7-day one unsaid. */
export interface Reading {
  metric: string | null;
  /** What the rule's denominator counts ('visits', 'page views'), when known. */
  unit: string | null;
  was: { value: number | null; of: number | null };
  now: { value: number | null; of: number | null } | null;
  wasDays: number | null;
  nowDays: number | null;
}

/** A row the run is about to stop raising, as `persist.ts` selects it. */
export interface Leaving {
  stable_key: string;
  rule_id: string;
  metric_name: string | null;
  metric_value: number | string | null;
  denominator: number | string | null;
  rate: number | string | null;
  predicted_metric: string | null;
  /** `strength_basis.window` and `.unit` at the row's last firing. */
  basis_window: string | null;
  basis_unit: string | null;
}

/** This run's reading of a metric, from the window the row's rule fires on. */
export interface ReadNow {
  read: (metric: string, ruleId: string) => { value: number | null; denominator: number | null };
  /** Days that window covers. */
  days: (ruleId: string) => number | null;
}

const numOrNull = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** Days the row's last reading covered: its stored window, or one week for a
 *  row written before 0271 (the weekly job read one week then). A crawl fact
 *  states no window. */
function daysOfWindow(window: string | null): number | null {
  if (window == null) return 7;
  const m = /last (\d+) days/.exec(window);
  if (m) return Number(m[1]);
  return window.startsWith('this week') ? 7 : null;
}

/**
 * Why a row left the list, and what it reads now — only what is true this
 * week. A candidate the run held back says its reason; one the rule did not
 * produce at all is compared on the metric it named, read from the SAME
 * window its rule fires on ("went from a to b"), and otherwise says plainly it
 * did not fire.
 */
export function resolutionOf(
  row: Leaving,
  held: ReadonlyMap<string, Held>,
  readNow?: ReadNow,
): { reason: ResolvedReason; reading: Reading } {
  const rate = numOrNull(row.rate);
  // `of` is set exactly when `value` is a rate (a share of `of`); a bare
  // count carries `of: null`, so a reader never prints a count as a percent.
  const was = rate != null ? { value: rate, of: numOrNull(row.denominator) } : { value: numOrNull(row.metric_value), of: null };
  const base = {
    metric: row.metric_name,
    unit: row.basis_unit ?? null,
    was,
    wasDays: daysOfWindow(row.basis_window),
    nowDays: readNow?.days(row.rule_id) ?? null,
  };
  const h = held.get(row.stable_key);
  // #6: still seen, but leaving that page is the visit ending as it should.
  if (h?.code === 'expected_exit') return { reason: 'expected', reading: { ...base, now: null } };
  // Still found, but every blocked file is the site platform's own.
  if (h?.platform) return { reason: 'platform', reading: { ...base, now: null } };
  // #3: still found by the crawl, now one of the smaller problems in the roll-up.
  if (h?.code === 'rolled_up') return { reason: 'rolled_up', reading: { ...base, now: null } };
  if (h && (h.code === 'chance' || h.code === 'small' || h.code === 'muted' || h.code === 'disagreed')) {
    const now = h.n != null ? { value: h.of ? h.n / h.of : h.n, of: h.of ?? null } : null;
    return { reason: h.code === 'small' ? 'chance' : h.code, reading: { ...base, now } };
  }
  if (row.predicted_metric && readNow) {
    const r = readNow.read(row.predicted_metric, row.rule_id);
    if (r.value != null) return { reason: 'below_bar', reading: { ...base, now: { value: r.value, of: r.denominator } } };
    return { reason: 'not_measured', reading: { ...base, now: null } };
  }
  return { reason: 'did_not_fire', reading: { ...base, now: null } };
}
