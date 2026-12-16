// CVL-633: the start rows (0569 job_run_starts). Their own module, not job-runs.ts: connect-server bundles job-runs.ts,
// and the 0211 test holds the dashboard pools to exactly the relations their code names; job_run_starts is not theirs.
import type { PgDriver } from './driver';
import { JOB_RUNS_KEEP_DAYS } from './job-runs';

/**
 * CVL-633: the row a run writes when it STARTS (0569 job_run_starts), so a run killed with its wrapper (a redeploy's
 * SIGTERM, an out-of-memory kill) still leaves a trace: a start with no job_runs row after it reads as lost
 * (ops-health.ts). Written by scripts/run-job.ts before it starts the job; insert-only.
 */
export async function recordJobStart(db: Pick<PgDriver, 'exec'>, input: { job: string; service: string; runId: string; attempt?: number }): Promise<void> {
  await db.exec('insert into job_run_starts (job, service, run_id, attempt) values ($1, $2, $3, $4)', [input.job, input.service, input.runId, input.attempt ?? 1]);
}

/**
 * CVL-633: job_run_starts past JOB_RUNS_KEEP_DAYS, pruned by job_run_starts_prune (0569), in the same window and
 * batches as pruneJobRuns. Returns how many rows went.
 */
export async function pruneJobRunStarts(db: PgDriver, now: Date = new Date()): Promise<number> {
  const hour = now.getUTCHours();
  if (hour < 2 || hour >= 4) return 0;
  const before = new Date(now.getTime() - JOB_RUNS_KEEP_DAYS * 86_400_000).toISOString();
  let total = 0;
  for (let batch = 0; batch < 5; batch++) {
    const n = Number((await db.query<{ n: number }>('select public.job_run_starts_prune($1::timestamptz, 1000) as n', [before]))[0]?.n ?? 0);
    total += n;
    if (n < 1000) break;
  }
  return total;
}
