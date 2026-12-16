import { windowArgs, windowFilters, type AnalyticsWindow } from './analytics';
import type { PgDriver } from './driver';

/**
 * CVL-70 / S7 — Web Vitals p75, per path (the Performance section), and the
 * ONE definition of what a Web Vitals sample is.
 *
 * S4's KPI header already prints an LCP p75 tile. Two independent copies of
 * "which rows count and how the percentile is taken" is how the same range
 * ends up reading 2.9s on the Overview and 3.1s on Performance, so the sample
 * predicate, the value cast and the percentile all live here and `reports.ts`
 * imports them for the tile. Same population, same maths, both surfaces.
 *
 * Backing store: raw `events_v2`. The 0016 rollup MVs carry neither a path nor
 * a utm dimension, so reading them would make the shipped filter bar's Source
 * and Campaign controls silently no-op on this section — exactly what PRD A1 /
 * panel-v2 H4 forbid. events_v2 promotes `path`, `utm_source`, `utm_campaign`
 * and `is_internal` to typed columns, so every filter the bar sends lands.
 */

export const WEB_VITALS_EVENT_KEY = 'web_vitals';

/** The metrics the draft's Performance table draws, and nothing else. */
export type VitalMetric = 'lcp' | 'cls' | 'inp';
export const VITAL_METRICS: readonly VitalMetric[] = ['lcp', 'cls', 'inp'];

/**
 * "What 3 of 4 visitors actually experience" — the draft's own words for the
 * p75 every Core Web Vitals threshold is defined against.
 */
export const VITALS_PERCENTILE = 0.75;

/**
 * Core Web Vitals "good" / "needs improvement" boundaries (web.dev).
 *
 * Lives here with the rest of the vitals vocabulary rather than inside one
 * consumer: the Performance section colours its chips from these numbers and
 * CVL-78 / T3 puts the SAME "good" figure into the fix instructions it hands a
 * builder. Two copies of a threshold is how a page shows an amber chip while
 * the instruction next to it names a target it already meets.
 */
export const VITALS_THRESHOLDS = {
  lcp: { good: 2500, poor: 4000 },
  cls: { good: 0.1, poor: 0.25 },
  inp: { good: 200, poor: 500 },
} as const satisfies Record<VitalMetric, { good: number; poor: number }>;

/** A row counts as a sample for `metric` only when the property is a JSON
 *  number — a string "2500" or a null is not a measurement. */
export function vitalSampleFilter(alias: string, metric: VitalMetric): string {
  return `${alias}.event_key = '${WEB_VITALS_EVENT_KEY}' AND jsonb_typeof(${alias}.properties->'${metric}') = 'number'`;
}

export function vitalSampleValue(alias: string, metric: VitalMetric): string {
  return `(${alias}.properties->>'${metric}')::double precision`;
}

/** Milliseconds render as whole ms; CLS is a unitless ratio drawn to 2 dp, so
 *  rounding it to an integer would print every page as "0". */
export function roundVital(metric: VitalMetric, value: number | null): number | null {
  if (value === null || value === undefined) return null;
  return metric === 'cls' ? Math.round(value * 1000) / 1000 : Math.round(value);
}

export interface PathVitals {
  /** null = events that carried no path (server-sent / pre-path rows). */
  path: string | null;
  /** web_vitals events in scope for this path, whatever they measured. */
  samples: number;
  lcp_p75_ms: number | null;
  lcp_samples: number;
  cls_p75: number | null;
  cls_samples: number;
  inp_p75_ms: number | null;
  inp_samples: number;
}

interface RawRow {
  path: string | null;
  samples: number;
  lcp: number | null;
  lcp_samples: number;
  cls: number | null;
  cls_samples: number;
  inp: number | null;
  inp_samples: number;
}

/**
 * Per-path p75 for every drawn metric, busiest path first.
 *
 * Each metric is percentiled over ITS OWN samples (`FILTER`), never over the
 * union: a page whose browsers reported LCP but not INP must show an LCP
 * figure and an honest blank for INP, not an INP computed from three rows out
 * of eighty. A path with no sample for a metric reports null — absent is
 * absent, never a fabricated 0.
 */
export async function vitalsByPath(
  db: PgDriver,
  workspaceId: string,
  opts: AnalyticsWindow,
): Promise<PathVitals[]> {
  const percentile = (metric: VitalMetric): string =>
    `percentile_cont(${VITALS_PERCENTILE}) WITHIN GROUP (ORDER BY ${vitalSampleValue('e', metric)})
       FILTER (WHERE ${vitalSampleFilter('e', metric)}) AS ${metric},
     COUNT(*) FILTER (WHERE ${vitalSampleFilter('e', metric)})::int AS ${metric}_samples`;

  const rows = await db.query<RawRow>(
    `SELECT e.path AS path,
            COUNT(*)::int AS samples,
            ${VITAL_METRICS.map(percentile).join(',\n            ')}
     FROM events_v2 e
     WHERE e.workspace_id = $1
       AND e.event_key = '${WEB_VITALS_EVENT_KEY}'
       ${windowFilters('e', 2)}
     GROUP BY e.path
     ORDER BY samples DESC, path ASC`,
    [workspaceId, ...windowArgs(opts)],
  );

  return rows.map((row) => ({
    path: row.path,
    samples: row.samples,
    lcp_p75_ms: roundVital('lcp', row.lcp),
    lcp_samples: row.lcp_samples,
    cls_p75: roundVital('cls', row.cls),
    cls_samples: row.cls_samples,
    inp_p75_ms: roundVital('inp', row.inp),
    inp_samples: row.inp_samples,
  }));
}
