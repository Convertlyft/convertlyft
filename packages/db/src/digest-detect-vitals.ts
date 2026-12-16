import { vitalsPercentile, vitalsReadings } from '../../../apps/web/rollup-vitals-read.mjs';
import { ROLLUP_EVENTS_V_OK } from '../../../apps/web/rollup-versions.mjs';
import type { PgDriver } from './driver';
import { VITALS_PERCENTILE, VITAL_METRICS, roundVital, type VitalMetric } from './vitals';
import {
  TRAILING_DAYS,
  VITALS_REGRESSION_MIN_SAMPLES,
  VITALS_REGRESSION_RELATIVE_THRESHOLD,
  round4,
  type VitalsRegressionFinding,
} from './digest';

/**
 * CVL-74 / S11 — pages that got slower.
 *
 * One of the five detectors `digest-detectors.ts` runs. Read-only and
 * side-effect free like the rest of them.
 */

type VitalsRow = Record<string, number | null> & { path: string };

/**
 * Per-path p75 on the reported day against the same path's p75 over the 7 days
 * before it, one metric at a time.
 *
 * A sample is a web_vitals reading whose metric is a JSON number, cast as
 * `vitals.ts` casts it, and the percentile is `vitals.ts`'s, so a page the
 * digest calls slower reads the same number on the Performance section. Every metric is percentiled over ITS OWN readings, so a
 * page whose browsers reported LCP but not INP is never judged on an INP drawn
 * from three rows.
 *
 * The stated floor is on the reported day (`VITALS_REGRESSION_MIN_SAMPLES`);
 * the trailing window only has to be non-empty, because a path with no history
 * has no "own normal" to have regressed from and is skipped entirely.
 */
export async function vitalsRegressions(
  db: PgDriver,
  workspaceId: string,
  digestDate: string,
): Promise<VitalsRegressionFinding[]> {
  // CVL-863: the readings from the hourly rollup's day table (rollup_vitals_day, 0605) for the whole UTC days it holds,
  // raw for the rest (apps/web/rollup-vitals-read.mjs), by the day they HAPPENED, as the dashboard counts them. Each value
  // comes with how many readings had it; the p75 is taken from those counts (vitalsPercentile), the raw one exactly.
  const block = (metric: VitalMetric): string => {
    const on = (today: boolean) => `p.metric = '${metric}' AND ${today ? '' : 'NOT '}p.today`;
    return `MAX(p.p) FILTER (WHERE ${on(true)}) AS ${metric}_day,
            COALESCE(MAX(p.n) FILTER (WHERE ${on(true)}), 0)::int AS ${metric}_day_n,
            MAX(p.p) FILTER (WHERE ${on(false)}) AS ${metric}_base,
            COALESCE(MAX(p.n) FILTER (WHERE ${on(false)}), 0)::int AS ${metric}_base_n`;
  };
  const readings = vitalsReadings('$1::uuid', `($2::date - $3::int)::timestamp at time zone 'UTC'`,
    `($2::date + 1)::timestamp at time zone 'UTC'`, '$4::int[]');

  const rows = await db.query<VitalsRow>(
    `WITH ${readings},
     pz AS (${vitalsPercentile('select path, metric, day = $2::date as today, value, n from vz where day <= $2::date', 'path, metric, today', VITALS_PERCENTILE)})
     SELECT p.path AS path,
            ${VITAL_METRICS.map(block).join(',\n            ')}
     FROM pz p
     GROUP BY p.path`,
    [workspaceId, digestDate, TRAILING_DAYS, [...ROLLUP_EVENTS_V_OK]],
  );

  const findings: VitalsRegressionFinding[] = [];
  for (const row of rows) {
    for (const metric of VITAL_METRICS) {
      const samples = Number(row[`${metric}_day_n`] ?? 0);
      const baselineSamples = Number(row[`${metric}_base_n`] ?? 0);
      const day = row[`${metric}_day`];
      const base = row[`${metric}_base`];
      if (samples < VITALS_REGRESSION_MIN_SAMPLES || baselineSamples === 0) continue;
      if (day === null || day === undefined || base === null || base === undefined || base === 0) {
        continue;
      }
      const relative = (day - base) / base;
      if (relative < VITALS_REGRESSION_RELATIVE_THRESHOLD) continue;
      findings.push({
        type: 'vitals_regression',
        path: row.path,
        metric,
        p75: roundVital(metric, day)!,
        baseline_p75: roundVital(metric, base)!,
        relative_change: round4(relative),
        samples,
        baseline_samples: baselineSamples,
      });
    }
  }
  // Worst regression first; the path breaks ties so the order is stable.
  return findings.sort(
    (a, b) => b.relative_change - a.relative_change || a.path.localeCompare(b.path),
  );
}
