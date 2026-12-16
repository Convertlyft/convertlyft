/**
 * WHICH PAGES THE CONVERTED SESSIONS CAME FROM.
 *
 * WHY THIS EXISTS, measured rather than asserted. On 2026-09-01 the owner asked
 * [removed when published: a note that named a real site or a private business detail]
 * from?" and Ask answered "we don't have a page-by-page breakdown in the
 * readings" — while the dashboard's own Paths page had been showing exactly that
 * for months (`pageStats` in `apps/web/explore-sql.mjs`). The data was one
 * group-by away and no tool exposed it, so the assistant told the owner the
 * product could not do something the product does.
 *
 * IT REPORTS BOTH DEFINITIONS OF "CONVERTED", AND THAT IS THE POINT OF THE FILE.
 * This product already counts conversions two ways, on two screens:
 *
 *   - `cvl_kpi` counts sessions with at least one PURCHASE-STAGE event. On
 * [removed when published: a note that named a real site or a private business detail]
 *   - the Paths page counts `sessions.converted`, the broader flag ingest sets
 *     when a session hits any conversion marker. Over the same window, summed
 *     across pages, that is 167.
 *
 * Both are real; they answer different questions. A breakdown that picked one
 * silently would have contradicted whichever screen the owner looked at next,
 * and the contradiction would have looked like a bug in the numbers rather than
 * a difference in definitions. So both ride, named, and the payload says which
 * is which.
 *
 * ENTRY PAGE, NOT THE PAGE THE PURCHASE FIRED ON. They are different questions
 * with different answers — a checkout that converts is not the page that earned
 * the visit — and a reading that quietly answered the other one would be worse
 * than no reading.
 */
import type { PgDriver } from './driver';
import { lostViewsSql, lostVisitsSql, windowArgs, windowFilters, type AnalyticsWindow } from './analytics';

export interface PageConversion {
  readonly path: string;
  /** Visits whose first page view in the window is this page (cvl_paths `started`). */
  readonly sessions: number;
  /**
   * Sessions with a purchase-stage event — the same numerator `cvl_kpi` uses.
   * `null` when the workspace has no purchase stage mapped, which is a fact
   * about the setup and not a page that converts nobody.
   */
  readonly purchase_sessions: number | null;
  /** Sessions ingest flagged as converted — the number the Paths page shows. */
  readonly goal_sessions: number;
  /** Pageviews of this page, whenever in the session it was seen. */
  readonly pageviews: number;
  /** purchase_sessions ÷ sessions; null when either side cannot be divided. */
  readonly purchase_rate: number | null;
  /** goal_sessions ÷ sessions; null over zero sessions. */
  readonly goal_rate: number | null;
}

/** How many pages to answer with. A reading is not an export. */
const ROWS = 15;

export async function pageConversions(
  db: PgDriver,
  workspaceId: string,
  purchaseStageId: string | null,
  opts: AnalyticsWindow,
): Promise<PageConversion[]> {
  const rows = await db.query<{
    path: string;
    sessions: number;
    purchase_sessions: number;
    goal_sessions: number;
    pageviews: number;
  }>(
    `WITH per_session AS (
       -- CVL-1047: only the events stamped with the purchase stage (idx_events_v2_ws_stage, 0517), not every event of
       -- the window: the one use of this is "did the visit buy in the window" (purchased), and a visit with no such
       -- [removed when published: a note that named a real site or a private business detail]
       -- the window (at 28 days, a scan of the whole month's partition). $2 is the same purchase stage as before; with
       -- none (null) nothing matches, as before.
       SELECT DISTINCT e.session_id, true AS purchased
         FROM events_v2 e
        WHERE e.workspace_id = $1 AND e.stage_id IS NOT NULL AND e.stage_id = $2::uuid AND e.session_id IS NOT NULL
          -- Excluded for the reason kpiTotals excludes it: bot_filtered is the
          -- tracker REPORTING a drop, not a visit.
          AND e.event_key <> 'bot_filtered'
          ${windowFilters('e', 3)}
     ),
     -- CVL-1047: the window's page views, read once for both the visit's first page and the page counts (seen).
     pv AS MATERIALIZED (
       SELECT e.session_id, e.path, e.occurred_at, e.event_id
         FROM events_v2 e
        WHERE e.workspace_id = $1 AND e.event_key = 'pageview'
          ${windowFilters('e', 3)}
     ),
     -- THE ENTRY PAGE IS THE VISIT'S FIRST PAGE VIEW IN THE WINDOW (backlog 73),
     -- the Paths page's "started" (apps/web/page-flow-sql.mjs). sessions.entry_path
     -- is the first event of any kind, and started_at can sit before the window:
     -- counted that way the same page read 89 here and 102 on cvl_paths.
     first_view AS (
       SELECT DISTINCT ON (pv.session_id) pv.session_id, pv.path
         FROM pv
        WHERE pv.session_id IS NOT NULL
        ORDER BY pv.session_id, pv.occurred_at, pv.event_id
     ),
     -- A visit whose page view was lost entered on its entry page, as Paths' "started" counts it
     -- (page-flow-sql.mjs); one that also has a page view in the window is counted from that view.
     entered AS (
       SELECT fv.path, fv.session_id, COALESCE(s.converted, false) AS converted
         FROM first_view fv
         LEFT JOIN sessions s ON s.workspace_id = $1 AND s.session_id = fv.session_id
        WHERE fv.path IS NOT NULL
       UNION ALL
       SELECT lv.path, lv.session_id, lv.converted FROM (${lostVisitsSql(3)}) lv
        WHERE NOT EXISTS (SELECT 1 FROM first_view fv WHERE fv.session_id = lv.session_id)
     ),
     seen AS (
       SELECT path, SUM(n)::int AS pageviews FROM (
         SELECT pv.path, 1 AS n FROM pv WHERE pv.path IS NOT NULL
         UNION ALL ${lostViewsSql(3)}) z
        GROUP BY 1
     ),
     grouped AS (
       SELECT en.path,
              COUNT(*)::int AS sessions,
              COUNT(*) FILTER (WHERE ps.purchased)::int AS purchase_sessions,
              COUNT(*) FILTER (WHERE en.converted)::int AS goal_sessions
         FROM entered en LEFT JOIN per_session ps ON ps.session_id = en.session_id
        GROUP BY 1
     )
     SELECT g.path, g.sessions, g.purchase_sessions, g.goal_sessions,
            COALESCE(sn.pageviews, 0) AS pageviews
       FROM grouped g LEFT JOIN seen sn ON sn.path = g.path
      ORDER BY g.goal_sessions DESC, g.sessions DESC, g.path ASC
      LIMIT ${ROWS}`,
    [workspaceId, purchaseStageId, ...windowArgs(opts)],
  );
  return rows.map((row) => ({
    path: row.path,
    sessions: row.sessions,
    // NULL, NOT ZERO, WHEN NOTHING IS MAPPED. With no purchase stage the count
    // is zero for every page, and "this page converted nobody" about a site
    // that never told us what a conversion is would be our error stated as
    // their result.
    purchase_sessions: purchaseStageId === null ? null : row.purchase_sessions,
    goal_sessions: row.goal_sessions,
    pageviews: row.pageviews,
    // A RATE OVER ZERO SESSIONS IS NULL, NOT ZERO — the law every other reading
    // in this package obeys.
    purchase_rate:
      purchaseStageId === null || row.sessions === 0 ? null : row.purchase_sessions / row.sessions,
    goal_rate: row.sessions === 0 ? null : row.goal_sessions / row.sessions,
  }));
}
