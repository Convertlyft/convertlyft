import type { PgDriver } from './driver';
import { rankMarketsDueOn } from './seo-rank-schedule';

/**
 * APP TOUCH-UPS #25 (2026-10-11) — A RANK RUN WHOSE RESULTS LANDED IS DONE.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * positions had been read, and the lease sweep closed it `failed`. The owner
 * saw a failure for a check that had in fact happened. So before the sweep
 * closes a rank run it asks one question of the run's own day: was every
 * keyword of every market due that day read?
 *
 * "READ" MEANS AN OBSERVATION OR AN HONEST "COULD NOT MEASURE" — ranked,
 * not_seen or missing — for every keyword of every market `rankMarketsDueOn`
 * names for that date, nothing still `pending` or `posted`, and at least one
 * actual observation. A run killed between two markets has no rows for the
 * second and stays `failed`, so the next claim resumes and collects it; a run
 * with a task still out at the vendor stays `failed` for the same reason.
 *
 * NEW RUNS ONLY. Nothing here revisits a row already closed; it only decides
 * how a `running` row past its lease is closed. No backfill.
 *
 * What it does NOT finish: the weekly add-ons that ride the run (rivals,
 * backlinks, AI answers) may not have run. Each checks its own cadence and is
 * picked up on its next due day.
 */

const SETTLED_SUMMARY =
  'Rank positions were read for every tracked search on this day. The run stopped before it wrote its full summary.';

interface Candidate {
  id: string;
  workspace_id: string;
  run_date: string;
}

interface LeaseScope {
  leaseMinutes: number;
  nowIso?: string;
  runType?: string;
  workspaceId?: string;
}

/** Whether every due keyword of `run_date` was read. */
async function resultsLanded(db: PgDriver, run: Candidate): Promise<boolean> {
  const due = await rankMarketsDueOn(db, run.workspace_id, run.run_date);
  if (due.length === 0) return false;
  const intents = await db.query<{ keyword: string; location_code: number; language_code: string; device: string; status: string }>(
    `SELECT lower(keyword) AS keyword, location_code, language_code, device, status
       FROM seo_rank_intents WHERE workspace_id = $1 AND run_date = $2::date`,
    [run.workspace_id, run.run_date],
  );
  if (intents.some((i) => i.status === 'pending' || i.status === 'posted')) return false;
  if (!intents.some((i) => i.status === 'ranked' || i.status === 'not_seen')) return false;
  const read = new Set(intents.map((i) => `${i.location_code}|${i.language_code}|${i.device}|${i.keyword}`));
  return due.every((m) =>
    m.keywords.every((k) => read.has(`${m.locationCode}|${m.languageCode}|${m.device}|${String(k).toLowerCase()}`)));
}

/**
 * Close every rank run past its lease whose results all landed as `published`,
 * and answer the ones it closed. `finished_at` is the last observation's time:
 * that is when the work was demonstrably done.
 */
export async function settleLandedRankRuns(db: PgDriver, scope: LeaseScope): Promise<Candidate[]> {
  if (scope.runType && scope.runType !== 'seo_rank_batch') return [];
  const candidates = await db.query<Candidate>(
    `SELECT id, workspace_id, to_char(run_date, 'YYYY-MM-DD') AS run_date FROM operator_runs
      WHERE run_type = 'seo_rank_batch' AND status = 'running'
        AND claimed_at < COALESCE($1::timestamptz, now()) - make_interval(mins => $2::int)
        AND ($3::uuid IS NULL OR workspace_id = $3::uuid)
      ORDER BY run_date, workspace_id`,
    [scope.nowIso ?? null, scope.leaseMinutes, scope.workspaceId ?? null],
  );
  const settled: Candidate[] = [];
  for (const run of candidates) {
    if (!(await resultsLanded(db, run))) continue;
    const rows = await db.query<{ id: string }>(
      `UPDATE operator_runs r SET status = 'published', error = NULL, summary = COALESCE(r.summary, $2),
              finished_at = COALESCE((SELECT max(observed_at) FROM seo_rank_intents i
                                       WHERE i.workspace_id = r.workspace_id AND i.run_date = r.run_date), now()),
              updated_at = now()
        WHERE r.id = $1 AND r.status = 'running' RETURNING r.id`,
      [run.id, SETTLED_SUMMARY],
    );
    if (rows[0]) settled.push(run);
  }
  return settled;
}
