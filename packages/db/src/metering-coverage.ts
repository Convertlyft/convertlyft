import type { PgDriver } from './driver';
import type { Vendor } from './vendor-calls';

/**
 * 0266 — THE DAILY RECONCILIATION (pricing spec §6.4).
 *
 * One row per vendor per run: the vendor's cumulative reading at `now`, the
 * window since the previous reading, what the vendor billed in it (the
 * counter delta) and what vendor_calls recorded in it. The job that calls this
 * (scripts/metering-reconcile.ts) reads the vendors; this module reads and
 * writes the database only, so it is tested against the real migrated schema
 * with the readings injected.
 */

export interface CoverageInput {
  vendor: Vendor;
  now: Date;
  /** The vendor's cumulative figure at `now`: OpenRouter usage USD, DataForSEO
   *  balance USD. null for a vendor that has none (Typesafe). */
  counterUsd: number | null;
}

export interface CoverageRow {
  id: number;
  vendor: Vendor;
  window_start: string;
  window_end: string;
  day: string;
  vendor_counter: number | null;
  vendor_reported_usd: number | null;
  recorded_usd: number;
  estimated_usd: number;
  calls: number;
  unpriced_calls: number;
  unpriced_by_feature: Array<{ feature: string; calls: number }>;
  coverage_pct: number | null;
  unmetered_usd: number | null;
  alerted: boolean;
}

/** Spec §6.4: alert under 95% coverage, or more than $2 unmetered in a window. */
export const COVERAGE_ALERT_PCT = 95;
export const UNMETERED_ALERT_USD = 2;
/** A quiet window ($0.03 of $0.04 is 75%) is noise, not a hole: the percentage
 *  rule applies once the vendor billed at least this much in the window. */
export const COVERAGE_ALERT_MIN_REPORTED_USD = 0.25;

/** A first run has no previous reading: it bills this long a window. */
const FIRST_WINDOW_HOURS = 24;

const num = (v: string | number | null): number | null => (v === null || v === undefined ? null : Number(v));

/** How the vendor's counter moves when money is spent. OpenRouter's usage
 *  rises; DataForSEO's balance falls. */
const SPEND_SIGN: Record<Vendor, 1 | -1 | 0> = { openrouter: 1, dataforseo: -1, typesafe: 0 };

export function needsAlert(row: Pick<CoverageRow, 'vendor_reported_usd' | 'recorded_usd' | 'coverage_pct' | 'unmetered_usd'>): boolean {
  if (row.vendor_reported_usd === null || row.coverage_pct === null || row.unmetered_usd === null) return false;
  if (row.unmetered_usd > UNMETERED_ALERT_USD) return true;
  return row.vendor_reported_usd >= COVERAGE_ALERT_MIN_REPORTED_USD && row.coverage_pct < COVERAGE_ALERT_PCT;
}

export async function computeCoverage(db: PgDriver, input: CoverageInput): Promise<CoverageRow> {
  const now = input.now.toISOString();
  const prev = (await db.query<{ window_end: string; vendor_counter: string | null }>(
    `select window_end, vendor_counter::text from metering_coverage where vendor = $1 order by window_end desc limit 1`,
    [input.vendor],
  ))[0] ?? null;
  const windowStart = prev ? new Date(prev.window_end) : new Date(input.now.getTime() - FIRST_WINDOW_HOURS * 3_600_000);

  const [sums] = await db.query<{ recorded: string; estimated: string; calls: string; unpriced: string }>(
    `select coalesce(sum(cost_usd), 0)::text as recorded,
            coalesce(sum(cost_usd) filter (where cost_source = 'estimated'), 0)::text as estimated,
            count(*)::text as calls,
            count(*) filter (where cost_usd is null)::text as unpriced
       from vendor_calls where vendor = $1 and created_at > $2::timestamptz and created_at <= $3::timestamptz`,
    [input.vendor, windowStart.toISOString(), now],
  );
  const unpriced = await db.query<{ feature: string; calls: string }>(
    `select feature, count(*)::text as calls from vendor_calls
      where vendor = $1 and cost_usd is null and created_at > $2::timestamptz and created_at <= $3::timestamptz
      group by feature order by count(*) desc, feature`,
    [input.vendor, windowStart.toISOString(), now],
  );

  const recorded = Number(sums!.recorded);
  const prevCounter = prev ? num(prev.vendor_counter) : null;
  const sign = SPEND_SIGN[input.vendor];
  let reported: number | null = null;
  if (sign !== 0 && input.counterUsd !== null && prevCounter !== null) {
    const delta = sign * (input.counterUsd - prevCounter);
    // A counter that moved the wrong way (a top-up, a reset) makes the window
    // unknowable; the reading is still stored so the next window is sound.
    reported = delta >= 0 ? Number(delta.toFixed(6)) : null;
  }
  const coverage = reported === null ? null : reported === 0 ? 100 : Number(Math.min(100, (recorded / reported) * 100).toFixed(2));
  const unmetered = reported === null ? null : Number(Math.max(reported - recorded, 0).toFixed(6));
  const alerted = needsAlert({ vendor_reported_usd: reported, recorded_usd: recorded, coverage_pct: coverage, unmetered_usd: unmetered });

  const [row] = await db.query<Record<string, string | number | boolean | null>>(
    `insert into metering_coverage
       (vendor, window_start, window_end, day, vendor_counter, vendor_reported_usd, recorded_usd, estimated_usd,
        calls, unpriced_calls, unpriced_by_feature, coverage_pct, unmetered_usd, alerted)
     values ($1, $2::timestamptz, $3::timestamptz, ($3::timestamptz at time zone 'UTC')::date, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13)
     returning id, vendor, window_start, window_end, day::text, vendor_counter::text, vendor_reported_usd::text,
               recorded_usd::text, estimated_usd::text, calls, unpriced_calls, unpriced_by_feature, coverage_pct::text, unmetered_usd::text, alerted`,
    [
      input.vendor, windowStart.toISOString(), now, input.counterUsd, reported, recorded, Number(sums!.estimated),
      Number(sums!.calls), Number(sums!.unpriced), JSON.stringify(unpriced.map((u) => ({ feature: u.feature, calls: Number(u.calls) }))),
      coverage, unmetered, alerted,
    ],
  );
  const r = row!;
  return {
    id: Number(r.id),
    vendor: r.vendor as Vendor,
    window_start: String(r.window_start),
    window_end: String(r.window_end),
    day: String(r.day),
    vendor_counter: num(r.vendor_counter as string | null),
    vendor_reported_usd: num(r.vendor_reported_usd as string | null),
    recorded_usd: Number(r.recorded_usd),
    estimated_usd: Number(r.estimated_usd),
    calls: Number(r.calls),
    unpriced_calls: Number(r.unpriced_calls),
    unpriced_by_feature: (r.unpriced_by_feature as unknown as Array<{ feature: string; calls: number }>) ?? [],
    coverage_pct: num(r.coverage_pct as string | null),
    unmetered_usd: num(r.unmetered_usd as string | null),
    alerted: Boolean(r.alerted),
  };
}
