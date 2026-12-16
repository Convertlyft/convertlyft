import type { PgDriver } from './driver';
import { ensureScheduledRun } from './operator-runs';
import type { SeoLane } from './seo-cycle';
import { SEO_RANK_BATCH_RUN_TYPE } from './seo-rank';

/**
 * S20 — THE CALLER "THE FIRST RUN FIRES AT SETUP" WAS MISSING.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * IT WAS NEVER THE CADENCE THAT HELD THE FIRST RUN BACK
 * ────────────────────────────────────────────────────────────────────────────
 * `laneDue(lane, null, now)` answers `true` for a lane that has never run, and
 * has from the day it was written. The clause was false anyway, because
 * answering "yes, you may" is not the same as somebody asking: the crawl had a
 * caller (S32 starts it behind the stepper) and rank, backlinks and AI
 * visibility had none at all. A site set up on a Tuesday heard nothing about
 * its rankings until the following Monday's slot.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * ONE ROW STARTS THREE LANES
 * ────────────────────────────────────────────────────────────────────────────
 * The rank batch is the slot the backlink profile, the link gap and the AI
 * visibility pull all ride, each behind its own cadence gate. So this creates
 * the rank run and the other two come with it — due, because they have never
 * run. Creating a row per lane would give one tenant three daily ceilings and
 * therefore no ceiling: `dailyOperatorSpend` bounds a RUN, and three runs
 * bound nothing together.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT "FIRES" MEANS HERE, AND WHY IT IS A ROW
 * ────────────────────────────────────────────────────────────────────────────
 * This product's existing answer to "start a run now" is a scheduled row that
 * the worker claims when it sweeps — that is what `/connect/operator/schedule`
 * does for the assistant's approval card, and this follows it rather than
 * inventing a second way to begin a run. It also means the first run obeys
 * every rule a scheduled one does: one claim, one attempt fence, one daily
 * ceiling. A setup path that called a vendor directly would have none of them,
 * and would spend an owner's money inside a form submission.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * "HAS IT EVER RUN", NOT "HAS IT RUN TODAY"
 * ────────────────────────────────────────────────────────────────────────────
 * The second question would put a settled tenant back on the first-run path
 * every day and buy a run outside its own cadence. A FAILED first run is also
 * not restarted here: a failed row stays claimable, so the retry belongs to the
 * run lifecycle, and a second row would give one tenant two open runs.
 */

/** The lanes setup starts. The crawl is not one of them — it has its own caller
 *  in the stepper, and two crawls of one site on one day is a bill and a race. */
export const FIRST_RUN_LANES = ['rank', 'backlinks', 'ai_visibility'] as const satisfies readonly SeoLane[];

/**
 * Start the first run for a workspace that has never had one.
 *
 * @returns the lanes started, or an empty list when this workspace has run
 *   before — which is also what a second call during the same setup returns.
 */
export async function startFirstRuns(
  db: PgDriver,
  workspaceId: string,
  runDate: string,
): Promise<SeoLane[]> {
  const ran = await db.query<{ one: number }>(
    `SELECT 1 AS one FROM operator_runs
      WHERE workspace_id = $1 AND run_type = $2 LIMIT 1`,
    [workspaceId, SEO_RANK_BATCH_RUN_TYPE],
  );
  if (ran.length > 0) return [];
  // No tracked keywords, no batch: it would only end skipped. rank-cron picks the site up once it tracks some.
  const tracked = await db.query<{ one: number }>(
    `SELECT 1 AS one FROM seo_rank_targets WHERE workspace_id = $1 AND cardinality(keywords) > 0 LIMIT 1`,
    [workspaceId],
  );
  if (tracked.length === 0) return [];
  await ensureScheduledRun(db, workspaceId, SEO_RANK_BATCH_RUN_TYPE, runDate);
  return [...FIRST_RUN_LANES];
}

/**
 * Carry a never-claimed first run forward to the day that is about to run it.
 *
 * WHY THIS EXISTS. `rank-cron` creates and claims the row for ITS OWN run date,
 * so a workspace set up on a Tuesday had a Tuesday row that Monday's pass never
 * looked at. It sat `scheduled` for ever, and an owner reading the ledger saw a
 * pending first run nothing would ever claim. Scheduling a row the scheduler
 * cannot see is worse than scheduling none at all.
 *
 * ONLY A ROW THAT HAS NEVER BEEN ATTEMPTED. `attempt = 0` and `scheduled` mean
 * a marker of intent and nothing else: no claim, no money, no vendor call. A
 * row that WAS attempted carries a date that is a fact about a day's work, and
 * moving it would rewrite the ledger — its retry belongs to the run lifecycle,
 * which already readmits `failed` and `halted_budget`.
 *
 * AND IT NEVER COLLIDES. (workspace, run_type, run_date) is unique, so a blind
 * UPDATE onto a day that already has a row raises. When today already has one,
 * today's row is the real one and the stale marker is simply removed.
 *
 * @returns whether a stale marker was carried forward.
 */
export async function carryFirstRunForward(
  db: PgDriver,
  workspaceId: string,
  runDate: string,
): Promise<boolean> {
  const stale = await db.query<{ id: string }>(
    `SELECT id FROM operator_runs
      WHERE workspace_id = $1 AND run_type = $2
        AND run_date < $3::date AND status = 'scheduled' AND attempt = 0
      ORDER BY run_date ASC`,
    [workspaceId, SEO_RANK_BATCH_RUN_TYPE, runDate],
  );
  if (stale.length === 0) return false;

  const taken = await db.query<{ one: number }>(
    `SELECT 1 AS one FROM operator_runs
      WHERE workspace_id = $1 AND run_type = $2 AND run_date = $3::date`,
    [workspaceId, SEO_RANK_BATCH_RUN_TYPE, runDate],
  );
  if (taken.length > 0) {
    // Today's row is the one that will run. The markers are noise in the
    // ledger and are dropped rather than left to accumulate.
    await db.query(
      `DELETE FROM operator_runs WHERE id = ANY($1::uuid[])`,
      [stale.map((r) => r.id)],
    );
    return false;
  }

  // The oldest marker becomes today's row; any others are duplicates of the
  // same intent and go with them.
  const [first, ...rest] = stale;
  await db.query(
    `UPDATE operator_runs SET run_date = $2::date, updated_at = now() WHERE id = $1`,
    [first!.id, runDate],
  );
  if (rest.length > 0) {
    await db.query(`DELETE FROM operator_runs WHERE id = ANY($1::uuid[])`, [rest.map((r) => r.id)]);
  }
  return true;
}
