/**
 * S20 — THE FIRST RUN, STARTED FROM SETUP.
 *
 * The plain-ESM half of `packages/db/src/seo-first-run.ts`, which holds the
 * reasoning. This copy exists because the setup path is `seo-actions.mjs`, run
 * by Node directly, and it cannot import TypeScript — the same boundary
 * `seo-caps.mjs` sits on, and like that one it is pinned to its twin by a test
 * (`tests/seo-first-run-parity.test.ts`) rather than by a comment.
 *
 * WHAT THE PARITY TEST IS ACTUALLY FOR. If this file named a run type nothing
 * claims, the failure would be silent in the worst way: the row is written,
 * setup reports the run started, no runner answers to that type, and the
 * owner's first run simply never happens. The test holds this string equal to
 * `SEO_RANK_BATCH_RUN_TYPE`.
 */

/** The run the rank batch claims. One row; the backlink profile, the link gap
 *  and the AI visibility pull all ride it, each behind its own cadence gate. */
export const FIRST_RUN_TYPE = 'seo_rank_batch';

/** The lanes this starts. Not the crawl — the stepper already starts that, and
 *  two crawls of one site on one day is a bill and a race. */
export const FIRST_RUN_LANES = ['rank', 'backlinks', 'ai_visibility'];

/**
 * Start the first run for a workspace that has never had one.
 *
 * `query` is the caller's `pool.query`, passed in so this file holds a rule and
 * not a connection.
 *
 * @returns the lanes started, or `[]` when this workspace has run before —
 *   which is also what a second save during the same setup returns.
 */
export async function startFirstRuns(query, workspaceId, runDate) {
  // "HAS IT EVER RUN", not "has it run today": the second question would put a
  // settled tenant back on the first-run path every day. A FAILED row counts as
  // having run, because it stays claimable and the retry belongs to the run
  // lifecycle — a second row would give one tenant two open runs.
  const seen = await query(
    `select 1 as one from operator_runs
      where workspace_id = $1 and run_type = $2 limit 1`,
    [workspaceId, FIRST_RUN_TYPE],
  );
  if ((seen?.rows ?? []).length > 0) return [];
  // No tracked keywords, no batch: it would only end skipped. rank-cron picks the site up once it tracks some.
  const tracked = await query(
    `select 1 as one from seo_rank_targets where workspace_id = $1 and cardinality(keywords) > 0 limit 1`,
    [workspaceId],
  );
  if ((tracked?.rows ?? []).length === 0) return [];
  await query(
    `insert into operator_runs (workspace_id, run_type, run_date)
     values ($1, $2, $3::date)
     on conflict (workspace_id, run_type, run_date) do nothing`,
    [workspaceId, FIRST_RUN_TYPE, runDate],
  );
  return [...FIRST_RUN_LANES];
}
