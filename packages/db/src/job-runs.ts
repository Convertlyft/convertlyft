import type { PgDriver } from './driver';
import { captureAndSend } from './server-errors';

/**
 * CVL-211 — a run marker, so "ran and did nothing" is distinguishable from
 * "never ran".
 *
 * CVL-206's freshness check reads the newest row a job produced. That is the
 * right check for a job whose output is a row, and it cannot work for a sweep,
 * whose output is an absence: a sweep that deleted nothing and a sweep that was
 * never installed are the same query result. The replay sweep has been in that
 * state since it was installed and CVL-102's capture sweep joined it, which is
 * what turned this from a note into a ticket with two callers.
 *
 * The marker is per RUN, not per result. Every scheduled job writes one on
 * every run including a no-op one, and the alarm reads `max(ran_at)`.
 */

/**
 * The names jobs record themselves under. A constant rather than a string at
 * each call site, because the alarm and the writer have to agree exactly and a
 * typo would read as "never ran" — which is the failure this table exists to
 * make impossible.
 */
export const JOB_REPLAY_SWEEP = 'replay-sweep';
export const JOB_HEATMAP_SWEEP = 'heatmap-sweep';
export const JOB_MAUTIC_SYNC = 'mautic-sync';

export type JobOutcome = 'ok' | 'failed';

/**
 * CVL-217 — which code is installed where this ran.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * fallback is the literal string `unknown`, and that is the honest answer
 * rather than a gap: a box updated by hand has no marker, and a run that
 * cannot say what produced it should say exactly that. Before this ticket
 * every run was in that state and nothing recorded it.
 *
 * ON RAILWAY THERE IS NO MARKER (2026-10-05). Railway injects the commit it
 * built as `RAILWAY_GIT_COMMIT_SHA`, and that is read first. Only reading the
 * marker left every Railway job that took this default — insight-weekly,
 * errors-forecast, heatmap-sweep, replay-sweep — recording 'unknown', while
 * the three that read Railway's variable at their own call site did not
 * (tests/job-runs-sha.test.ts). A blank value is skipped: an unset reference
 * resolves to an empty string.
 */
export function deployedSha(env: Record<string, string | undefined> = process.env): string {
  // A8: the Vercel crons (billing refill, crawl webhooks, seo-flow, the ops
  // alerter) write markers too; Vercel exposes the commit it deployed.
  for (const name of ['RAILWAY_GIT_COMMIT_SHA', 'CONVERTLYFT_DEPLOYED_SHA', 'VERCEL_GIT_COMMIT_SHA']) {
    const sha = env[name]?.trim();
    if (sha) return sha;
  }
  return 'unknown';
}

export interface JobRun {
  job: string;
  ran_at: string;
  outcome: JobOutcome;
  counts: Record<string, unknown>;
  detail: string | null;
}

export interface RecordJobRunInput {
  job: string;
  outcome: JobOutcome;
  /** Whatever the job counted. A sweep that removed nothing records zero. */
  counts?: Record<string, unknown>;
  /**
   * CVL-217: which code produced this run. `deployedSha()` when omitted:
   * Railway's `RAILWAY_GIT_COMMIT_SHA`, else `CONVERTLYFT_DEPLOYED_SHA`, which
   * `run-cron.sh` exports from the box's `DEPLOYED_SHA` marker.
   */
  deployedSha?: string;
  detail?: string | null;
  /** Injected only by tests; production always uses the database clock. */
  ranAt?: string;
  /** How long the run took. Defaults to `runDurationMs()` (Railway only). */
  durationMs?: number;
}

/**
 * SPEED-SCALE-BUILD trigger T4 ("a job's pass time is over half its interval")
 * needs a pass time, and job_runs never had one. A Railway cron is a fresh
 * process per run, so the process's age when it records the run IS the pass
 * time (start-up included, a few seconds). Anywhere else — a warm Vercel
 * function, a test — process age means nothing, so nothing is recorded.
 */
export function runDurationMs(env: Record<string, string | undefined> = process.env): number | undefined {
  return env.RAILWAY_GIT_COMMIT_SHA?.trim() || env.RAILWAY_ENVIRONMENT_NAME?.trim()
    ? Math.round(process.uptime() * 1000)
    : undefined;
}

/**
 * CVL-582 S8: where a pass's time goes, for a job's marker (counts.phase_ms). Each lap adds the time since the last
 * lap to its phase, so a phase met once per site sums over the sites and the phases add up to the whole pass.
 */
export function phaseTimer(now: () => number = Date.now): { ms: Record<string, number>; lap: (phase: string) => void } {
  const ms: Record<string, number> = {};
  let at = now();
  return {
    ms,
    lap(phase) {
      const t = now();
      ms[phase] = (ms[phase] ?? 0) + t - at;
      at = t;
    },
  };
}

/**
 * Record that a job ran. Called on EVERY run — a no-op run is the case this
 * exists for, so a caller that only records when it did something has
 * reintroduced the bug.
 */
export async function recordJobRun(db: Pick<PgDriver, 'exec'>, input: RecordJobRunInput): Promise<void> {
  // 0258: a failed run is also a platform error — one hook here instead of a
  // catch block in every cron script. Before the insert, so a run that failed
  // because the database is down still reaches Sentry. Never throws.
  if (input.outcome === 'failed') await captureAndSend(`job:${input.job}`.slice(0, 60), jobFailure(input.detail));
  // CVL-217: the sha rides in `counts` rather than a new column, deliberately.
  // Two migrations shipped ahead of their tables in one night — a merged
  // migration is not an applied one — and this ticket exists because the thing
  // that runs and the thing that was tested were different objects. Spending a
  // third DDL apply to hold one string would be answering that with more of it.
  // `counts` is jsonb and open by design; what it holds is what the job wants
  // recorded about the run, and "which code ran" is the most useful thing there.
  const durationMs = input.durationMs ?? runDurationMs();
  // CVL-388 S0: scripts/run-job.ts runs a failed nightly job once more with CVL_JOB_ATTEMPT=2.
  const attempt = Number(process.env.CVL_JOB_ATTEMPT);
  const counts = {
    ...(attempt > 1 ? { attempt } : {}),
    ...(input.counts ?? {}),
    deployed_sha: input.deployedSha ?? deployedSha(),
    ...(durationMs === undefined ? {} : { duration_ms: durationMs }),
  };
  await db.exec(
    `INSERT INTO job_runs (job, outcome, counts, detail, ran_at)
     VALUES ($1, $2, $3::jsonb, $4, coalesce($5::timestamptz, now()))`,
    [
      input.job,
      input.outcome,
      JSON.stringify(counts),
      input.detail ?? null,
      input.ranAt ?? null,
    ],
  );
}

/** CVL-393: how many days of job_runs are kept (the database function job_runs_prune holds the same 30). */
export const JOB_RUNS_KEEP_DAYS = 30;

/**
 * CVL-393: job_runs past JOB_RUNS_KEEP_DAYS, pruned by job_runs_prune (which keeps each job's newest two and newest ok
 * row): only 02:00-03:59 UTC (the owner's window for production writes), at most five batches of 1,000 a run. Returns
 * how many rows went.
 */
export async function pruneJobRuns(db: PgDriver, now: Date = new Date()): Promise<number> {
  const hour = now.getUTCHours();
  if (hour < 2 || hour >= 4) return 0;
  const before = new Date(now.getTime() - JOB_RUNS_KEEP_DAYS * 86_400_000).toISOString();
  let total = 0;
  for (let batch = 0; batch < 5; batch++) {
    const n = Number((await db.query<{ n: number }>('select public.job_runs_prune($1::timestamptz, 1000) as n', [before]))[0]?.n ?? 0);
    total += n;
    if (n < 1000) break;
  }
  return total;
}

/** The most recent run of a job, or null if it has never run. */
export async function latestJobRun(db: PgDriver, job: string): Promise<JobRun | null> {
  const rows = await db.query<Omit<JobRun, 'ran_at'> & { ran_at: string | Date }>(
    `SELECT job, ran_at, outcome, counts, detail
       FROM job_runs
      WHERE job = $1
      ORDER BY ran_at DESC
      LIMIT 1`,
    [job],
  );
  const row = rows[0];
  if (!row) return null;
  // The driver hands back a Date for a timestamptz. Normalised here so every
  // caller — the alarm, a log line, a test — sees one type, and an ISO string
  // is the one that survives JSON.
  return { ...row, ran_at: new Date(row.ran_at).toISOString() };
}

/**
 * Jobs whose newest run is older than `maxAgeHours`, or which have never run.
 *
 * The `null` case is the whole point and is returned as a first-class row
 * rather than an empty result: a job that has never run is the most alarming
 * state there is, and the shape that hides it is the shape CVL-206 had to fix
 * once already.
 */
export async function staleJobs(
  db: PgDriver,
  jobs: readonly string[],
  maxAgeHours: number,
  now: Date = new Date(),
): Promise<Array<{ job: string; newest: string | null }>> {
  const out: Array<{ job: string; newest: string | null }> = [];
  for (const job of jobs) {
    const latest = await latestJobRun(db, job);
    if (!latest) {
      out.push({ job, newest: null });
      continue;
    }
    const age = now.getTime() - Date.parse(latest.ran_at);
    if (age > maxAgeHours * 3_600_000) out.push({ job, newest: latest.ran_at });
  }
  return out;
}

/** A failed run as an error with no stack: its fingerprint is the job and its (folded) detail. */
function jobFailure(detail: string | null | undefined): Error {
  const error = new Error(detail || 'the run failed and recorded no detail');
  error.name = 'JobFailed';
  error.stack = undefined;
  return error;
}
