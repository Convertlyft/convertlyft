/**
 * G6 (SPEED-SCALE-BUILD) — guardrails for an owner's running test.
 *
 * Checked every 15 minutes (scripts/swap-guardrails.ts), in this order:
 *   1. the split — people arriving far from the split that was set (SRM) means
 *      something filters one version; the test stops and results pause;
 *   2. harm — a version the results engine says gets FEWER people to the goal
 *      (its always-valid interval wholly below the original) is reverted;
 *   3. errors — a version whose people hit errors more often than the
 *      original's by more than the test's error_limit (the interval's lower
 *      bound past it) is reverted.
 * A revert stops the test, switches every arm off and recompiles, which drops
 * the CDN copy of the tag (cdn-purge.ts; from the Railway cron that is the
 * REST purge, so the job needs VERCEL_TOKEN and VERCEL_TEAM): a new visitor
 * sees the original on their next page view, a returning one within one more
 * (the boot's 60 s browser revalidation, T1). The reason is stored and said in
 * the room.
 */
import { compileAndBake, type SwapStore } from './swaps';
import { RECEIVED_SLACK, readArmStats } from './experiment-results';
import { halfWidth, judgeTest } from './experiment-engine';

/** Below this many people in either arm, the error check waits. */
const MIN_PER_ARM = 100;

/** Stop a running test: status stopped, every arm off, recompiled. `reason` null = the owner paused it. */
export async function stopTest(db: SwapStore, workspaceId: string, testId: string, reason: string | null): Promise<boolean> {
  const stopped = await db.query<{ id: string }>(
    `UPDATE swap_experiments
        SET status = 'stopped', stopped_at = now(), stop_reason = $3, updated_at = now()
      WHERE id = $2 AND workspace_id = $1 AND status = 'running' AND plan_doc IS NULL
      RETURNING id`,
    [workspaceId, testId, reason],
  );
  if (stopped.length === 0) return false;
  await db.query(`UPDATE swaps SET enabled = false, updated_at = now() WHERE workspace_id = $1 AND experiment_id = $2`, [
    workspaceId,
    testId,
  ]);
  await compileAndBake(db, workspaceId);
  return true;
}

/** People per arm who hit an error after first seeing the test. One bounded query. */
async function readArmErrors(db: SwapStore, workspaceId: string, testId: string): Promise<Map<string, number>> {
  const rows = await db.query<{ arm: string; errored: number }>(
    // CVL-738: one bounded read of the exposed visitors' exceptions, joined once (the latest exception of a visitor is
    // after its first exposure exactly when one is), not one probe of events_v2 per exposed visitor. The received_at
    // floors lose no counted row (experiment-results.ts readArmStats says why).
    `WITH x AS MATERIALIZED (
       SELECT e.properties->>'arm' AS arm, e.visitor_id, MIN(e.occurred_at) AS first_seen
         FROM events_v2 e
        WHERE e.workspace_id = $1 AND e.event_key = 'experiment_exposure' AND e.properties->>'experiment_id' = $2
          AND e.received_at >= coalesce((SELECT s.created_at FROM swap_experiments s WHERE s.workspace_id = $1 AND s.id::text = $2),
                                        '-infinity'::timestamptz) - interval '${RECEIVED_SLACK}'
        GROUP BY 1, 2
     ),
     err AS MATERIALIZED (
       SELECT g.visitor_id, MAX(g.occurred_at) AS last_err
         FROM events_v2 g
        WHERE g.workspace_id = $1 AND g.event_key = 'exception'
          AND g.received_at >= (SELECT MIN(first_seen) FROM x) - interval '${RECEIVED_SLACK}'
          AND g.visitor_id IN (SELECT visitor_id FROM x)
        GROUP BY 1
     )
     SELECT x.arm, COUNT(DISTINCT x.visitor_id)::int AS errored
       FROM x JOIN err ON err.visitor_id = x.visitor_id AND err.last_err >= x.first_seen
      GROUP BY 1`,
    [workspaceId, testId],
  );
  return new Map(rows.map((r) => [r.arm, r.errored]));
}
/** For experiment-arm-floors-cvl738.test.ts, which holds this read to its pre-floor form. */
export const readArmErrorsForTesting = readArmErrors;

export interface GuardRun {
  checked: number;
  reverted: Array<{ workspaceId: string; testId: string; reason: 'srm' | 'guardrail_harm' | 'guardrail_errors' }>;
  /** CVL-582 S17c: tests left unjudged because their span reaches a month of events that was archived. */
  archived?: string[];
}

export async function guardRunningTests(
  db: SwapStore,
  opts: { archived?: (workspaceId: string, since: string | null) => Promise<boolean> } = {},
): Promise<GuardRun> {
  const tests = await db.query<{
    id: string;
    workspace_id: string;
    since: string | null;
    goal_event_key: string | null;
    goal_path: string | null;
    arms_split: number[];
    min_effect: number;
    error_limit: number;
  }>(
    `SELECT id, workspace_id, to_char(started_at - interval '28 days', 'YYYY-MM-DD') AS since, goal_event_key, goal_path, arms_split,
            min_effect::float8 AS min_effect, error_limit::float8 AS error_limit
       FROM swap_experiments WHERE status = 'running' AND plan_doc IS NULL
      ORDER BY started_at ASC NULLS LAST, id ASC`,
  );
  const run: GuardRun = { checked: tests.length, reverted: [] };
  for (const t of tests) {
    // CVL-582 S17c: from its start (less the 28-day CUPED look-back) the test's counts would miss an archived month,
    // and a revert on what is left would be a guess. Left running, and named.
    if (await opts.archived?.(t.workspace_id, t.since)) {
      (run.archived ??= []).push(t.id);
      continue;
    }
    const stats = await readArmStats(db as never, t.workspace_id, t.id, t.goal_event_key, t.goal_path);
    if (stats.length < 2) continue;
    const judged = judgeTest(stats, { split: t.arms_split, minEffect: Number(t.min_effect) || 0.1 });
    let reason: GuardRun['reverted'][number]['reason'] | null = null;
    if (judged.srm) reason = 'srm';
    else if (t.goal_event_key && judged.variants.some((v) => v.verdict === 'roll_back' && v.harm)) reason = 'guardrail_harm';
    else {
      const errors = await readArmErrors(db, t.workspace_id, t.id);
      const control = stats.find((a) => a.control);
      if (control && control.n >= MIN_PER_ARM) {
        const ec = (errors.get(control.arm) ?? 0) / control.n;
        const limit = Number(t.error_limit) || 0.5;
        for (const v of stats.filter((a) => !a.control && a.n >= MIN_PER_ARM)) {
          const ev = (errors.get(v.arm) ?? 0) / v.n;
          const variance = (ev * (1 - ev)) / v.n + (ec * (1 - ec)) / control.n;
          // Mixing scale: the rise worth catching, at least 5 points. A tiny τ
          // makes the always-valid interval needlessly wide at guardrail sample sizes.
          const tau = Math.max(limit * ec, 0.05);
          const half = halfWidth(Math.max(variance, 1e-9), tau * tau);
          if (ev - ec - half > limit * Math.max(ec, 0.001)) {
            reason = 'guardrail_errors';
            break;
          }
        }
      }
    }
    if (reason && (await stopTest(db, t.workspace_id, t.id, reason))) {
      run.reverted.push({ workspaceId: t.workspace_id, testId: t.id, reason });
    }
  }
  return run;
}

/** The owner's sentence for why a test stopped on its own, or null for one they paused. */
export function stopReasonLine(reason: string | null, split: readonly number[]): string | null {
  if (reason === 'srm') {
    return `Your ${split.join('/')} split is off — people were not arriving as set, so results are paused and everyone sees the original.`;
  }
  if (reason === 'guardrail_harm') {
    return 'Reverted automatically: a version was getting fewer people to the goal than the original. Everyone sees the original now.';
  }
  if (reason === 'guardrail_errors') {
    return 'Reverted automatically: people on a version hit errors more often than people on the original, past the limit set for this test. Everyone sees the original now.';
  }
  return null;
}
