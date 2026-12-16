// THE ROWS OF ONE STORED RUN (moved out of seo-audit-rows.mjs, CVL-461 S49): what a reader that needs every row at once
// reads — the logs view and the weekly digest — with no route doors attached, so importing it pulls in no audit door
// (the MCP door's dashboard role is granted only what its code names, packages/db/tests/cvl-dashboard-0211.test.ts).
import { MAX_STORED_ROWS, spiderRowsUpTo } from './seo-spider-client.mjs';

/** Whether this stored run's rows live on the crawler rather than with it. */
export function rowsOnCrawler(run) {
  return Boolean(run) && run.provider === 'spider' && Boolean(run.task_id) && run.pages == null;
}

/**
 * The rows of one stored run for a reader that needs them all at once — the
 * logs view and the weekly digest — bounded at MAX_STORED_ROWS and said so
 * when cut. The blob when the run has one (in whichever contract it was
 * stored), otherwise the crawler's pages, one request per page.
 *
 * @param run { task_id, provider, pages, summary }
 * @returns { rows, truncated }
 */
export async function crawlRows(env, ws, run) {
  if (Array.isArray(run?.pages)) {
    const rows = run.summary?.contract === 'native-1' ? run.pages : run.pages.flatMap((r) => r?.items ?? []);
    return { rows, truncated: run.summary?.truncated === true };
  }
  if (!rowsOnCrawler(run)) return { rows: [], truncated: false };
  const read = await spiderRowsUpTo(env, { ws, runId: run.task_id, max: MAX_STORED_ROWS });
  return { rows: read.rows, truncated: read.truncated };
}
