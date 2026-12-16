import { SEO_RANK_BATCH_RUN_TYPE, scheduleRuns, type ClaimedRunInfo, type PgDriver, type RunnerResult } from '@convertlyft/db';
import { OPERATOR_OF } from './operator-packs';

/**
 * CVL-96 S8b — where a claimed run finds out what it is.
 *
 * This is the one function connecting CVL-86's sweep to every run class in
 * production, and it lives here rather than in `scripts/operator-worker.ts`
 * for the reason that file states about itself: it ends in `main()`, so
 * importing it boots a worker, and a module nobody can import is a module
 * nobody can test — which is how four wiring defects lived in it undetected.
 * A fifth was added there anyway when the rank batch was wired in: deleting
 * that line left the whole suite green while every claimed `seo_rank_batch`
 * run in production finished `failed` with "unknown run class". Moving the
 * decision here is what makes deleting it turn a test red instead.
 *
 * The dependencies are injected because the two lanes are built from
 * genuinely different material — the rank batch is a vendor pull with no
 * model, no pack and no spine; a narrated class needs the whole binding set
 * assembled from the filesystem — and this function's job is only to choose.
 */
export interface RunLanes {
  /** CVL-96's rank batch: `rankBatchRunner(db)`. */
  rankBatch: (run: ClaimedRunInfo) => Promise<RunnerResult>;
  /** Everything an operator narrates: `buildOperatorRunner(db, bindings)`. */
  narrated: (run: ClaimedRunInfo) => Promise<RunnerResult>;
  /** How a class with no lane is said out loud. */
  alert: (message: string) => void;
}

/**
 * THE WRITTEN REPORTS ARE SWITCHED OFF (owner decision, 2026-09-29). The first
 * real run had the model narrate six reports and the honesty gate withheld all
 * six; the narration stops and the data runs (the rank batch, and rank-cron
 * beside this worker) carry on. `OPERATOR_NARRATION=1` on the worker brings the
 * reports back. Read here, where every narrated run passes whichever door made
 * it — the weekly schedule, REST /api/operator/run, MCP cvl_operator_run.
 */
export const narrationEnabled = (env: Record<string, string | undefined> = process.env): boolean =>
  env.OPERATOR_NARRATION === '1';

export async function dispatchRun(
  run: ClaimedRunInfo,
  lanes: RunLanes,
  env: Record<string, string | undefined> = process.env,
): Promise<RunnerResult> {
  if (run.run_type === SEO_RANK_BATCH_RUN_TYPE) return lanes.rankBatch(run);
  if (!OPERATOR_OF[run.run_type]) {
    // A scheduled row for a class nobody owns is a wiring bug, and it must
    // not be one more `failed` run in a list. It is named.
    const error = `unknown run class: ${run.run_type}`;
    lanes.alert(error);
    return { outcome: 'failed', error };
  }
  // TERMINAL, and before any pull or model call: `failed` is re-claimable, so
  // the next sweep would take the row again and `sweepUntilIdle` would never
  // go idle. `aborted_script` is the terminal outcome that spends nothing; the
  // error says why in words, so nobody reads it as a broken script.
  if (!narrationEnabled(env)) {
    const error = `narration is switched off (OPERATOR_NARRATION): ${run.run_type} not written`;
    lanes.alert(`operator run ${run.id}: ${error}`);
    return { outcome: 'aborted_script', error };
  }
  return lanes.narrated(run);
}

/**
 * The worker's --schedule step: this week's report row for every workspace
 * whose tag is sending — or none at all while narration is switched off, so
 * the ledger does not fill with rows that exist only to be aborted.
 */
export async function scheduleReportRuns(
  db: PgDriver,
  runDate: string,
  nowIso: string,
  env: Record<string, string | undefined> = process.env,
): Promise<string[]> {
  return narrationEnabled(env) ? scheduleRuns(db, runDate, nowIso) : [];
}
