import { getDb, VITALS_THRESHOLDS, type PathVitals } from '@convertlyft/db';
import { MIN_SAMPLE } from '../../../../../../packages/db/src/behaviour-rules';
import { thresholdReason } from '../../../../lib/composers/honesty';
import { resolveReportScope } from '../../../../lib/report-scope';

/**
 * GET /api/reports/vitals — the Performance section (CVL-70 / S7): per-path
 * Web Vitals p75 for real visitors.
 *
 * The p75 itself is computed by packages/db's `vitalsByPath`, whose sample
 * predicate and percentile the S4 KPI header's LCP tile also uses — one range
 * can never read 2.9s on the Overview and 3.1s here.
 *
 * A page with no sample for a metric reports null and the table shows a dash.
 * Status chips use the published Core Web Vitals thresholds, not a house
 * opinion, and are omitted entirely for a page whose LCP was never measured.
 *
 * Auth: the reader model (secret_key OR an account that is a member of the
 * session workspace) — member -> 200, cross-tenant -> 403.
 */

/** Core Web Vitals "good" / "needs improvement" boundaries (web.dev). Moved
 *  into the db package's vitals vocabulary by CVL-78 / T3, which puts the same
 *  "good" figure into the fix instructions this section's chips are coloured
 *  by — one threshold, both surfaces. */
const THRESHOLDS = VITALS_THRESHOLDS;

export type VitalStatus = 'good' | 'needs_work' | 'poor' | null;

function status(value: number | null, metric: keyof typeof THRESHOLDS): VitalStatus {
  if (value === null) return null;
  if (value <= THRESHOLDS[metric].good) return 'good';
  return value <= THRESHOLDS[metric].poor ? 'needs_work' : 'poor';
}

/**
 * The page's overall chip is its WORST measured metric — a page that loads
 * fast but jumps around under the reader's thumb is not a good page.
 */
const RANK: Record<Exclude<VitalStatus, null>, number> = { good: 0, needs_work: 1, poor: 2 };

function worst(statuses: VitalStatus[]): VitalStatus {
  const measured = statuses.filter((s): s is Exclude<VitalStatus, null> => s !== null);
  if (measured.length === 0) return null;
  return measured.reduce((a, b) => (RANK[b] > RANK[a] ? b : a));
}

/**
 * CVL-327 — THE SAMPLE FLOOR, WHICH THIS ENDPOINT DID NOT APPLY.
 *
 * Production, one credential, one minute: `/api/reports/kpi` withheld the LCP
 * p75 as `sub_threshold` over 14 page loads, and this endpoint published the
 * same p75 and called it `good`. The owner saw the second one — `/app/perf`
 * read `1.7s · Good` while `/app` on the same session said the number was not
 * reportable. CVL-184 put the floor on the KPI composer and this route shipped
 * before it.
 *
 * PER METRIC, NOT PER ROW, because each metric is percentiled over its OWN
 * samples: production's `/` has 14 LCP readings and 7 CLS ones, and a floor
 * applied to the row would publish one verdict on the other's count.
 *
 * The floor is the workspace's own `leak_min_sample`, read by the caller and
 * passed in — the same number `composeKpi` gates on and the same one the funnel
 * report has always used. A literal here would be a second opinion about a
 * fact the database holds.
 *
 * `samples: 0` KEEPS ITS OLD SHAPE. `p75_ms: null` with a null status is what
 * this endpoint has always answered for a metric nobody measured, and `state`
 * is added beside it rather than replacing it — a consumer reading the null
 * gets the same answer it got yesterday.
 */
type MetricBlock =
  | { p75_ms?: number | null; p75?: number | null; samples: number; status: VitalStatus; state: 'ok' | 'absent' }
  | { samples: number; status: null; state: 'sub_threshold'; reason: string; display: string };

function metric(
  value: number | null,
  samples: number,
  kind: keyof typeof THRESHOLDS,
  minSample: number,
  unit: string,
): MetricBlock {
  const key = kind === 'cls' ? 'p75' : 'p75_ms';
  if (samples === 0) return { [key]: value, samples, status: null, state: 'absent' } as MetricBlock;
  if (samples < minSample) {
    // The sentence the KPI header already gives for exactly this, from the
    // same helper — two surfaces cannot word one limit two ways.
    const reason = thresholdReason(samples, minSample, unit);
    return { samples, status: null, state: 'sub_threshold', reason, display: reason };
  }
  return { [key]: value, samples, status: status(value, kind), state: 'ok' } as MetricBlock;
}

function toRow(row: PathVitals, minSample: number) {
  const lcp = metric(row.lcp_p75_ms, row.lcp_samples, 'lcp', minSample, 'page loads');
  const cls = metric(row.cls_p75, row.cls_samples, 'cls', minSample, 'page loads');
  const inp = metric(row.inp_p75_ms, row.inp_samples, 'inp', minSample, 'interactions');
  return {
    path: row.path,
    samples: row.samples,
    lcp,
    cls,
    inp,
    // A withheld metric contributes no verdict, so a row whose only measured
    // metric is under the floor carries no chip either — which is the whole
    // point: `Good` on fourteen page loads was the defect.
    status: worst([lcp.status, cls.status, inp.status]),
  };
}

export async function GET(req: Request): Promise<Response> {
  const resolved = await resolveReportScope(req, 'reports:read');
  if (!resolved.ok) return resolved.response;
  const { scope } = resolved;
  const db = await getDb();

  const paths = await db.vitalsByPath(scope.workspaceId, scope.opts);
  // Served at the top level for the same reason `/api/reports/kpi` serves it:
  // a consumer that sees a withheld figure can say what it was withheld
  // against without a second call. CVL-388: the same floor as the KPI report
  // (backlog 50): the platform's MIN_SAMPLE, raised by the workspace's own and
  // never lowered by it, so the two doors give one verdict for the same data.
  const minSample = Math.max(MIN_SAMPLE, await db.getLeakMinSample(scope.workspaceId));

  return Response.json({
    window: scope.window,
    filters: scope.filters,
    min_sample: minSample,
    paths: paths.map((row) => toRow(row, minSample)),
  });
}
