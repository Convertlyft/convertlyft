import type { PgDriver } from './driver';
import { DIGEST_DEAD_PAGES_SQL } from '../../../apps/web/digest-rollup-sql.mjs';
import { ROLLUP_EVENTS_V_OK } from '../../../apps/web/rollup-versions.mjs';
import {
  DEAD_PAGE_INTERACTION_KEYS,
  DEAD_PAGE_MAX_FINDINGS,
  DEAD_PAGE_MIN_PAGEVIEWS,
  DEAD_PAGE_PASSIVE_EVENT_KEYS,
  DEAD_PAGE_TRAILING_DAYS,
  receivedDay,
  receivedDaysRange,
  type DeadPageFinding,
} from './digest';

/**
 * CVL-74 / S11 — pages nobody uses.
 *
 * One of the five detectors `digest-detectors.ts` runs. Read-only and
 * side-effect free like the rest of them.
 */

/**
 * Pages with real traffic over the trailing window and nobody doing anything
 * on them.
 *
 * TWO GATES, answering two different questions, because neither answers the
 * other's.
 *
 * 1. CAN this workspace report use at all? `data-autocapture="false"` is a
 *    supported opt-out, and every interaction key the tracker emits comes from
 *    a listener registered behind that flag. For such a workspace the
 *    interaction count is structurally zero on EVERY page, so the per-page
 *    test would qualify the entire site and print one accusation per page. The
 *    probe asks the same window whether a single interaction event exists
 *    anywhere in the workspace; zero means "blind", not "dead", and the
 *    detector says nothing at all. A per-page test cannot see this — the
 *    evidence it needs is missing everywhere by construction.
 *
 * 2. Did anything happen on THIS page? Answered by a deny-list, not by the
 *    interaction allow-list: a page whose one non-pageview event was a
 *    `purchase`, an `identify`, a `site_search` or a funnel-stage resolution
 *    is a page somebody used, and the allow-list would have called it dead.
 *    A probe cannot see this either — the workspace reports interaction fine,
 *    just not on that page.
 *
 * Capped at `DEAD_PAGE_MAX_FINDINGS`, loudest first: a briefing names the
 * pages worth a morning, not every page a misconfiguration matched.
 */
export async function deadPages(
  db: PgDriver,
  workspaceId: string,
  digestDate: string,
): Promise<DeadPageFinding[]> {
  const window =
    `${receivedDay('e')} > $2::date - $3::int AND ${receivedDay('e')} <= $2::date` +
    ` AND ${receivedDaysRange('e', '$2::date - $3::int + 1', '$2::date')}`;
  const interactions = DEAD_PAGE_INTERACTION_KEYS.map((k) => `'${k}'`).join(', ');

  // CVA-59: EXISTS, not COUNT(*). The gate only asks "any at all?"; counting
  // [removed when published: a note that named a real site or a private business detail]
  // statement timeout and failed the whole workspace's digest. EXISTS: 78 ms.
  const probe = await db.query<{ any: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM events_v2 e
       WHERE e.workspace_id = $1
         AND e.is_internal = false
         AND ${window}
         AND e.event_key IN (${interactions})
     ) AS any`,
    [workspaceId, digestDate, DEAD_PAGE_TRAILING_DAYS],
  );
  if (!probe[0]?.any) return [];

  // [removed when published: a note that named a real site or a private business detail]
  // (the planner walked every site's week by the received-leading index). Now candidates come from the hourly
  // 'path' grain plus the raw tail, and each is probed on (workspace_id, path, received_at): same pages, counted
  // by when the events happened (digest-rollup-sql.mjs).
  const rows = await db.query<{ path: string; pageviews: number }>(DIGEST_DEAD_PAGES_SQL, [
    workspaceId,
    digestDate,
    DEAD_PAGE_TRAILING_DAYS,
    DEAD_PAGE_MIN_PAGEVIEWS,
    DEAD_PAGE_MAX_FINDINGS,
    [...ROLLUP_EVENTS_V_OK],
    [...DEAD_PAGE_PASSIVE_EVENT_KEYS],
  ]);
  return rows.map((row) => ({
    type: 'dead_page',
    path: row.path,
    pageviews: row.pageviews,
    days: DEAD_PAGE_TRAILING_DAYS,
  }));
}
