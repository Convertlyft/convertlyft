import { AdminStoreUnavailable, adminPool } from './admin-store.mjs';

/**
 * The read behind the admin Metering health page (admin module A11; pricing
 * spec §6.4, §8 step 8). Read only, as cvl_admin, through the two readers
 * migration 0263 grants — metering_coverage itself (0266) is not granted.
 *
 * WINDOW. The last 30 UTC days by the row's `day` (the UTC day its window
 * ends), from 00:00 UTC of (today − 29). The gate is not a date window: it is
 * each paid vendor's last GATE_ROWS rows, whenever they were written.
 */

export const WINDOW_DAYS = 30;
export const GATE_ROWS = 14;
export const VENDORS = ['openrouter', 'dataforseo', 'typesafe'];
/**
 * Each vendor's name and where its billed figure comes from
 * (packages/db/src/metering-coverage.ts). Sent with the rows so the page names
 * a vendor only for the admin, from the server: apps/web/src is held to
 * scripts/tests/banned-copy.test.ts, which keeps the search-data vendor's
 * name out of anything a customer reads.
 */
export const VENDOR_INFO = {
  openrouter: { label: 'OpenRouter', figureSource: 'OpenRouter key usage (cumulative USD), the rise between two daily readings' },
  dataforseo: { label: 'DataForSEO', figureSource: 'DataForSEO account balance (USD), the drop between two daily readings' },
  typesafe: { label: 'Typesafe (Jev)', figureSource: 'none: Typesafe has no usage endpoint, so only recorded and estimated dollars exist' },
};
/**
 * Spec §6.4, mirrored from packages/db/src/metering-coverage.ts
 * (COVERAGE_ALERT_PCT, UNMETERED_ALERT_USD): this directory cannot import the
 * TypeScript at run time. staging/tests/admin-metering-tab.test.mjs pins them equal.
 */
export const COVERAGE_AMBER_PCT = 95;
export const UNMETERED_AMBER_USD = 2;

function pool() {
  const p = adminPool();
  if (!p) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  return p;
}

const q = async (sql, params) => (await pool().query(sql, params)).rows;
const iso = (v) => (v === null || v === undefined ? null : new Date(v).toISOString());
/** A NULL stays NULL: an unknowable vendor figure is never shown as 0. */
const numOrNull = (v) => (v === null || v === undefined ? null : Number(v));
const day = (v) => (v === null || v === undefined ? null : (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)));

export async function meteringTab() {
  const [w] = await q(
    `select ((now() at time zone 'UTC')::date - ($1::int - 1)) as since,
            ((now() at time zone 'UTC')::date - ($1::int - 1))::timestamp at time zone 'UTC' as "from", now() as "to"`, [WINDOW_DAYS]);
  const [rows, gate] = await Promise.all([
    q(`select vendor, day::text as day, window_start, window_end, has_counter, first_reading, vendor_reported_usd,
              recorded_usd, estimated_usd, calls, unpriced_calls, unpriced_by_feature, coverage_pct, unmetered_usd,
              alerted, computed_at
         from admin_private.metering_coverage_rows($1::date)`, [day(w.since)]),
    q(`select vendor, rows_seen, rows_with_figure, min_coverage_pct, first_day::text as first_day, last_day::text as last_day
         from admin_private.metering_gate($1)`, [GATE_ROWS]),
  ]);
  return {
    window: { days: WINDOW_DAYS, from: iso(w.from), to: iso(w.to) },
    source: 'metering_coverage',
    thresholds: { coveragePct: COVERAGE_AMBER_PCT, unmeteredUsd: UNMETERED_AMBER_USD },
    gate: {
      rows: GATE_ROWS,
      vendors: gate.map((g) => ({
        vendor: g.vendor,
        label: VENDOR_INFO[g.vendor]?.label ?? g.vendor,
        rowsSeen: Number(g.rows_seen),
        rowsWithFigure: Number(g.rows_with_figure),
        minCoveragePct: numOrNull(g.min_coverage_pct),
        firstDay: day(g.first_day),
        lastDay: day(g.last_day),
      })),
    },
    vendors: VENDORS.map((vendor) => ({
      vendor,
      ...VENDOR_INFO[vendor],
      rows: rows.filter((r) => r.vendor === vendor).map((r) => ({
        day: day(r.day),
        windowStart: iso(r.window_start),
        windowEnd: iso(r.window_end),
        hasCounter: r.has_counter,
        firstReading: r.first_reading,
        vendorReportedUsd: numOrNull(r.vendor_reported_usd),
        recordedUsd: Number(r.recorded_usd),
        estimatedUsd: Number(r.estimated_usd),
        calls: Number(r.calls),
        unpricedCalls: Number(r.unpriced_calls),
        unpricedByFeature: (r.unpriced_by_feature ?? []).map((f) => ({ feature: String(f.feature), calls: Number(f.calls) })),
        coveragePct: numOrNull(r.coverage_pct),
        unmeteredUsd: numOrNull(r.unmetered_usd),
        alerted: r.alerted,
        computedAt: iso(r.computed_at),
      })),
    })),
  };
}
