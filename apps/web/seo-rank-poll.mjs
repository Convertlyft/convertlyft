// COLLECTING A RANK CHECK THE OWNER RAN, for free.
//
// `run-rank-now` posts SERP tasks and answers immediately, because the vendor
// queues them — the batch runner polls the same tasks for up to ninety minutes.
// Something has to finish them, and reading a posted task back costs nothing
// (the charge is at task_post; task_get is free and the id is retrievable for
// thirty days). So the free GET route finishes them, exactly the shape
// `pollAudit` uses for a crawl.
//
// WHAT IT WILL NOT DO. It never writes a position it did not read:
//   - a task still in the vendor's queue is left alone. not-ready is not empty
//     is not failed, and "not seen in the top 100" recorded because the vendor
//     had not answered yet is a fact about our patience printed as a fact about
//     the owner's site.
//   - a result with no items but a non-zero se_results_count is OUR parse
//     failure, not a ranking. It is left for the next read.
//   - a task the vendor refused is marked missing — we could not measure it —
//     and never as an absence of ranking.
//
// WHAT ELSE IT KEEPS (CVL-482 1.2). The page it read is the same page the
// nightly collector reads, so it stores the same things off it: every other
// site's position (seo_competitor_sightings), the page's block types and its
// questions — at the one point every guard above has passed, as the collector
// does. Before this, "Check now" kept only the owner's own position and every
// rival read "not read yet" after a check that had read them.
import {
  SERP_TASK_GET_ADVANCED_PATH,
  dataForSeoGet,
  isParseFailure,
  rankOf,
} from './seo-client.mjs';
import { savePageExtras, trackedDomains } from './seo-rank-sightings.mjs';

/**
 * How many tasks one read finishes, and they go out TOGETHER.
 *
 * This runs inside a GET the dashboard is waiting on, so the cost that matters
 * is round trips, not requests: ten sequential task_gets would put seconds on
 * a read route. Ten concurrent ones cost about one.
 *
 * TEN IS OUR NUMBER, NOT THE VENDOR'S, and this comment used to say otherwise.
 * It cited `MAX_CONCURRENT_REQUESTS` — the vendor's 30 — as the ceiling here.
 * Read 2026-08-25 from the vendor's rate-limits page, that 30 governs Content
 * Analysis, Trends, Labs, Backlinks, AI Optimization and OnPage. SERP is not on
 * the list. Ten is ours because the database pool this service opens is
 * `max: 1`, so the writes behind more than ten in flight serialise anyway.
 *
 * These ten take slots from the SERP lane of the throttle in seo-client.mjs.
 * If the lane is full the read collects nothing this round: `collectOne`
 * swallows the refusal per task and the row stays 'posted' for the next read,
 * which is this file's documented failure mode already. Nothing is dropped and
 * nothing is recorded as a reading.
 *
 * Tasks are read BY STORED ID rather than off the vendor's ready-list. The
 * ready-list is consumed by whoever reads it first, so a batch runner polling
 * the same account could take an entry this service is waiting for and the row
 * would stay 'posted' for ever. A stored id is retrievable for thirty days and
 * belongs to nobody.
 */
export const MAX_TASKS_PER_POLL = 10;

/**
 * Finish whatever this workspace has posted and not yet collected.
 *
 * `deps` is the seo server's own { pool, dfsCtx, configured, bust }. Errors are
 * swallowed per task on purpose: the row stays 'posted' and the next read tries
 * again. Transport weather is never recorded as a failed reading.
 */
export async function pollRankChecks(deps, ws) {
  const { pool, dfsCtx, configured, bust } = deps;
  if (!configured) return 0;
  const { rows } = await pool.query(
    `select i.tag, i.task_id, i.depth, i.target_domain, i.run_date::text as run_date
       from seo_rank_intents i
      where i.workspace_id = $1 and i.status = 'posted' and i.task_id is not null
      order by i.post_attempted_at asc nulls last
      limit ${MAX_TASKS_PER_POLL}`,
    [ws],
  );
  if (rows.length === 0) return 0;
  const competitors = await trackedDomains(pool, ws);
  const collected = await Promise.all(rows.map((row) => collectOne(deps, ws, row, competitors)));
  const landed = collected.filter(Boolean).length;
  if (landed > 0) bust(ws);
  return landed;
}

/**
 * One task, read and recorded. Returns whether THIS read moved the row off 'posted' (CVL-538: the update claims the row
 * with RETURNING, so when the Rank tab and the 5-minute job read one task at once only one counts and stores its rivals).
 */
async function collectOne({ pool, dfsCtx }, ws, row, competitors) {
  try {
    const got = await dataForSeoGet(`${SERP_TASK_GET_ADVANCED_PATH}/${row.task_id}`, dfsCtx);
    if (got.failedTasks.length > 0) {
      // The vendor refused this one. We could not measure it; that is what
      // 'missing' means, and it is not a statement about the site.
      const { rows: won } = await pool.query(
        `update seo_rank_intents set status = 'missing', observed_at = now()
          where workspace_id = $1 and tag = $2 and status = 'posted' returning tag`,
        [ws, row.tag],
      );
      return won.length > 0;
    }
    const result = got.results[0];
    if (!result) return false; // still queued, or nothing returned yet
    const items = result.items ?? [];
    if (
      isParseFailure({
        itemsCount: result.items_count ?? items.length,
        seResultsCount: result.se_results_count ?? 0,
      })
    ) {
      return false;
    }
    const seen = rankOf(items, row.target_domain, row.depth);
    // CVL-538: the reading claims the row first; only the read that won stores the rivals. If that second write fails,
    // the 30-day refill (refillCandidates: a reading with no rivals and no page facts) stores them from the same task.
    const { rows: won } = await pool.query(
      `update seo_rank_intents
          set status = $3, position = $4, result_url = $5, check_url = $6, observed_at = now()
        where workspace_id = $1 and tag = $2 and status = 'posted' returning tag`,
      [
        ws,
        row.tag,
        seen.kind === 'ranked' ? 'ranked' : 'not_seen',
        seen.kind === 'ranked' ? seen.position : null,
        seen.kind === 'ranked' ? seen.url : null,
        result.check_url ?? null,
      ],
    );
    if (won.length === 0) return false;
    await savePageExtras(pool, ws, row, items, competitors).catch(() => null);
    return true;
  } catch {
    // Provider unreachable mid-poll: the row stays 'posted' and the next read
    // tries again. Never recorded as a reading on our transport weather.
    return false;
  }
}
