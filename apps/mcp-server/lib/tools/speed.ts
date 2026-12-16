/**
 * HOW FAST EACH PAGE ACTUALLY IS, per page rather than per site.
 *
 * WHY IT EXISTS. `cvl_kpi` reports one `lcp_p75_ms` for the whole workspace,
 * which answers "is the site slow" and never "which page". The tracker has been
 * [removed when published: a note that named a real site or a private business detail]
 * carrying lcp, inp, cls, fcp and long-task time — and no reading exposed any of
 * it. As of 2026-09-02 the watcher trips on a page that gets materially slower
 * than its own fortnight, so the assistant has to be able to answer the obvious
 * next question: which page, and by how much.
 *
 * P75, NOT AN AVERAGE, and the same statistic the Core Web Vitals programme
 * uses: a mean hides the quarter of visits that hurt, and it is the slow quarter
 * that leaves.
 *
 * IT REFUSES A PERCENTILE OVER TOO FEW READINGS. A p75 drawn from four samples
 * is a number with the shape of a fact and none of the content — the same
 * instinct `pageEngagement` obeys when it withholds a median.
 */
import { MIN_SAMPLE, dayInstants } from '../../../../packages/db/src/behaviour-rules';
import { ROLLUP_EVENTS_V_OK } from '../../../web/rollup-versions.mjs';
import { vitalsPercentile, vitalsReadings } from '../../../web/rollup-vitals-read.mjs';
import { spec, readWindowChecked, type McpTool, type ToolContext } from '../registry';

/** Below this a percentile is not a percentile: the one minimum sample every
 *  agent tool applies (`behaviour-rules.ts`, MCP/API backlog 50). It was 20
 *  here and 30 on cvl_kpi's own p75, so one page could be readable on one tool
 *  and withheld on the other. */
const MIN_SAMPLES = MIN_SAMPLE;

const ROWS = 15;

// CVL-863: the readings from the hourly rollup's day table (rollup_vitals_day, 0605) for the whole UTC days inside the
// window, raw for the rest (apps/web/rollup-vitals-read.mjs). Each metric over its OWN readings, as the digest and the
// Performance section take them, so one page shows one INP everywhere (before, INP and CLS came only from readings that
// also carried an LCP). A page is listed when it has LCP readings; `samples` counts those.
const SQL = `
WITH ${vitalsReadings('$1::uuid', '$2::timestamptz', `$3::timestamptz + interval '1 millisecond'`, '$5::int[]')},
pz AS (${vitalsPercentile('select path, metric, value, n from vz', 'path, metric', 0.75)}),
g AS (
SELECT p.path,
       COALESCE(MAX(p.n) FILTER (WHERE p.metric = 'lcp'), 0)::int AS samples,
       (MAX(p.p) FILTER (WHERE p.metric = 'lcp'))::int AS "lcp_p75_ms",
       (MAX(p.p) FILTER (WHERE p.metric = 'inp'))::int AS "inp_p75_ms",
       round((MAX(p.p) FILTER (WHERE p.metric = 'cls'))::numeric, 3)::float8 AS "cls_p75"
  FROM pz p
 GROUP BY p.path
HAVING MAX(p.n) FILTER (WHERE p.metric = 'lcp') > 0
), t AS (
SELECT COUNT(*)::int AS pages_read, (COUNT(*) FILTER (WHERE samples < $4))::int AS thin FROM g
)
-- CVL-462 row 26 (MCP-307): the readable pages are chosen BEFORE the limit, and every page is counted (t): a LIMIT
-- before the minimum-sample filter let slow, thin pages take every slot. One row even with no pages, for the counts.
SELECT t.pages_read, t.thin, r.*
  FROM t
  LEFT JOIN LATERAL (SELECT * FROM g WHERE samples >= $4 ORDER BY "lcp_p75_ms" DESC NULLS LAST LIMIT ${ROWS}) r ON true`;

interface Row {
  pages_read: number;
  thin: number;
  path: string | null;
  samples: number;
  lcp_p75_ms: number;
  inp_p75_ms: number | null;
  cls_p75: number | null;
}

export const pageSpeed: McpTool = {
  ...spec('cvl_page_speed'),
  async run(ctx: ToolContext, args: Record<string, unknown>) {
    const window = await readWindowChecked(args, ctx, ctx.reportZone);
    // The site's report days, like every dated tool (backlog 49, K2).
    const at = dayInstants(window.from, window.to, window.time_zone);
    const rows = await ctx.db.query<Row>(SQL, [ctx.workspaceId, at.from, at.to, MIN_SAMPLES, [...ROLLUP_EVENTS_V_OK]]);
    const pagesRead = rows[0]?.pages_read ?? 0;
    const thin = rows[0]?.thin ?? 0;
    const readable = rows.filter((r) => r.path !== null).map(({ pages_read: _r, thin: _t, ...page }) => page);
    return {
      evidence: 'measured' as const,
      window,
      statistic: 'p75 — three visits in four were this fast or faster',
      pages_read: pagesRead,
      pages: readable,
      // `note`, not `limit` (backlog 108): `limit` elsewhere is the argument
      // that sizes a page, not a sentence.
      ...(readable.length === 0
        ? {
            note:
              pagesRead === 0
                ? 'No page-speed readings arrived in this window. That is a statement about what was recorded, not a statement that the site is fast.'
                : `Every page in this window has fewer than ${MIN_SAMPLES} readings, so no percentile is worth quoting yet.`,
          }
        : thin > 0
          ? { note: `${thin} page(s) had fewer than ${MIN_SAMPLES} readings and are left out rather than reported thin.` }
          : {}),
    };
  },
};
