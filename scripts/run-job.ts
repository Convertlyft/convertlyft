/**
 * RUN A RAILWAY JOB, AND NEVER LET IT VANISH — every service's start command (scripts/fleet-start.mjs):
 *
 *   node_modules/.bin/vite-node scripts/run-job.ts <service> -- <the job's own command>
 *
 * WHY (2026-10-17 03:35Z). heatmap-capture threw in planning and the process died before its own
 * job_runs marker was written. The night read as "never ran", and job_missed would have said so only
 * after its window (36 h for a daily job). Most jobs catch and mark their own failures; what they
 * cannot catch is a throw before that code, an import that fails, an out-of-memory kill or a platform
 * timeout. This wrapper sits outside all of those.
 *
 * WHAT IT DOES. Runs the command (stdout and stderr pass straight through), keeps the last lines of
 * stderr, and when the command exits non-zero or is killed, checks whether the service's registry job
 * wrote a marker since the start. If not, it writes one: outcome 'failed', detail naming the exit and
 * the stderr tail. recordJobRun posts a failure to platform_errors, so the ops alerter hears of it on
 * its next tick. A job that failed and marked itself is left alone; a clean exit writes nothing; a
 * service with no registry job is passed through. The wrapper exits with the job's own code.
 *
 * ONE RETRY (CVL-388 S0). For the nightly jobs whose miss a person sees (RETRY_SERVICES), a failed run —
 * a non-zero exit, a kill, or a marker of its own saying 'failed' — runs once more 20 minutes later, with
 * CVL_JOB_ATTEMPT=2 so its marker records counts.attempt = 2. The second exit is the wrapper's exit.
 * Not a run whose marker says failed AND partial (counts.partial, CVL-786): it did its work and skipped some
 * units, and a retry would redo all of them to fail on the same one again.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * a job moves between them). For LOCKED_SERVICES only, before anything runs, the wrapper takes an advisory
 * lock keyed on the registry job (jobLockKey) on a connection of its own, and holds it for the whole run,
 * retry included. If another runner holds it, this one logs "skipped, another runner holds it", exits 0
 * and writes no marker: the holder writes the tick's. The lock alone stops OVERLAPPING runs, not a second
 * run of the same tick: Railway starts its container seconds to minutes after the box's :00 fire, and a
 * short job may be done by then. So, holding the lock, the wrapper also looks for a job_runs marker since
 * the tick began (the database's now() binned to the job's every-N-minutes cadence); one there means
 * "skipped, tick already ran", exit 0, no marker. The lock is TRANSACTION-scoped (pg_try_advisory_xact_lock inside one open
 * transaction), not a session lock, because the Supabase pooler on :6543 is transaction mode: there a
 * session lock lands on whichever backend served that statement and the unlock may land on another,
 * leaving the key held for good (measured on the prod pooler 2026-10-23: unlock answered false on :6543,
 * true on :5432). An open transaction pins one backend in both modes. It holds no snapshot while the job runs
 * (read committed), so it does not hold back vacuum, PROVIDED its last statement is a plain one: the lock and
 * tick reads are parameterised, and the unnamed portal of such a read keeps its snapshot (backend_xmin) while the
 * transaction idles (CVL-633, measured on prod 2026-10-31), so a parameterless `select 1` goes last, as the rec-pack
 * lock's heartbeat does. COMMIT, ROLLBACK or a dropped connection
 * releases it, so a crash cannot leave it held. Because that transaction idles for the whole run, a non-zero
 * idle_in_transaction_session_timeout on the lock connection would end it mid-run: read right after BEGIN, and
 * warned about (0 for cvl_cron and postgres, read by the Orchestrator 2026-10-23).
 * A lock that cannot be taken (no DATABASE_URL, the database unreachable, a query past
 * LOCK_QUERY_TIMEOUT_MS) never stops the job: it runs unlocked and says so, because one runner is the
 * normal state. Every other service (ingest-canary, the dead-man, among them) never opens the lock.
 *
 * A KILLED RUN LEAVES A TRACE (CVL-633). Before the job starts, the wrapper writes a job_run_starts row (0569) for a
 * service with a registry job, so a run killed WITH its wrapper (an out-of-memory kill of the container) is still seen:
 * a start with no job_runs row after it reads as lost on the Health tab (ops-health.ts). A SIGTERM or SIGINT to the
 * wrapper (a fleet redeploy, a restart, a stop) stops the job and writes its failed marker at once, counts.interrupted
 * naming the signal, so the alerter's failed paths hear of it; an interrupted run is never retried. Writing the start
 * never stops the job: a database that is down is said and the job runs.
 *
 * A HUNG RUN IS ENDED (CVL-633, 12 Nov 2026). lifecycle-email's 06:30:37Z run hung after its first line: no row, no
 * later tick (Railway starts none while one runs), and the fleet redeploy skipped the service as "running", for 2 h 26
 * min until it was found by hand. A service with a registry job now has a time limit per attempt (runLimitMinutesFor).
 * At the limit the wrapper writes the failed row (counts.timed_out, the limit in minutes), sends the job SIGTERM and
 * exits 124, at the latest STOP_GRACE_MS later, which ends the container. Measured 12 Nov (Bugs Lead, npm 10.9, on
 * #2504): a job started through `npm run` never gets that SIGTERM, npm does not pass it on. So for those the wrapper
 * waits the whole grace, and the container's end is what stops the job. A timed-out run is not retried.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { JOB_REGISTRY } from '../packages/db/src/job-registry.mjs';
import { PgNodeDriver, lockPool, openDriver, type PgDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { recordJobStart } from '../packages/db/src/job-run-starts';
import { jobArgvOf } from './fleet-start.mjs';

const STDERR_TAIL_CHARS = 600;
/** A marker written a moment before the wrapper's clock read still counts as this run's. */
const CLOCK_SLACK_MS = 5_000;
/** CVL-388 S0: the services that get one retry, and how long it waits. */
export const RETRY_SERVICES: ReadonlySet<string> = new Set(['digest-cron', 'digest-cron-weekly', 'insight-cron', 'rank-cron', 'gsc-capture']);
export const RETRY_DELAY_MS = 20 * 60_000;

/**
 * CVL-633: how long one attempt may run, in minutes, before the wrapper ends it (Orch ruling, 12 Nov 2026). The
 * longest runs seen on prod, 8–12 Nov (start row → its job_runs row; the hang apart): rank-cron 5.0 h (5.3 h on
 * 7 Nov), operator-worker 1.8 h, route-timing 46 min, site-reviews 29 min, rollup 13 min, every other job under 12 min.
 */
export const RUN_LIMIT_MINUTES = { ticking: 60, daily: 6 * 60, own: { 'rank-cron': 12 * 60 } as Readonly<Record<string, number>> } as const;
/** How long the wrapper waits for a job it stopped at its limit before it exits without it. */
export const STOP_GRACE_MS = 10_000;
/** The exit code of a run stopped at its time limit (as timeout(1)). */
const TIMED_OUT_EXIT = 124;

/**
 * A service's time limit in minutes: 60 for a job that runs every N minutes or hourly, 6 h for any other cadence
 * (daily, weekly), its own value where it has one; null with no registry job (no row could be written for it).
 */
export function runLimitMinutesFor(service: string): number | null {
  const entry = JOB_REGISTRY.find((e) => e.host === 'railway' && e.marker === 'job_runs' && e.service === service);
  if (!entry) return null;
  return RUN_LIMIT_MINUTES.own[service] ?? (/^(\*\/\d+|\d+) \* \* \* \*$/.test(entry.cadence) ? RUN_LIMIT_MINUTES.ticking : RUN_LIMIT_MINUTES.daily);
}

/** The registry job whose marker a Railway service writes (heatmap-capture → heatmap-sweep), or null. */
export function markerJobFor(service: string): string | null {
  return JOB_REGISTRY.find((e) => e.host === 'railway' && e.marker === 'job_runs' && e.service === service)?.job ?? null;
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * the same name on both hosts — the Railway service and the npm script run-cron.sh is called with — and the
 * test file holds that, the registry job and the file both run, equal.
 */
export const LOCKED_SERVICES: ReadonlySet<string> = new Set(['rollup', 'watch-sweep']);
// The lock's own pool and its 5 s query cap live in driver.ts (CVL-499 S1b: the rec1 packer lock uses them too).
export { LOCK_QUERY_TIMEOUT_MS, lockPool } from '../packages/db/src/driver';
/**
 * The registry job a locked service runs as, with its cadence; null when it has none. Any host: plan step 5
 * [removed when published: a note that named a real site or a private business detail]
 */
export function lockJobFor(
  service: string,
  registry: ReadonlyArray<{ job: string; service: string; cadence: string; marker: string }> = JOB_REGISTRY,
): { job: string; cadence: string } | null {
  const entry = registry.find((e) => e.marker === 'job_runs' && e.service === service);
  return entry ? { job: entry.job, cadence: entry.cadence } : null;
}

/** The advisory-lock key for a registry job: the same string on every host, so two hosts contend for one lock. */
export function jobLockKey(job: string): string {
  return `cvl-job:${job}`;
}

/** The tick length in minutes of a `*\/N * * * *` cadence; null for any other. */
export function tickMinutesOf(cadence: string): number | null {
  const minutes = /^\*\/(\d+) \* \* \* \*$/.exec(cadence)?.[1];
  return minutes ? Number(minutes) : null;
}

const JOB_LOCK_SQL = 'select pg_try_advisory_xact_lock(hashtext($1)) as locked';
/** `true`: a missing setting reads as null rather than an error that would abort the lock's transaction. */
const IDLE_TIMEOUT_SQL = "select current_setting('idle_in_transaction_session_timeout', true) as setting";
/**
 * A marker since this tick began. The boundary is taken on the DATABASE clock, the clock ran_at is written on,
 * with no slack: a marker is written at the END of a run, so the previous tick's run that finished seconds
 * before the boundary must not count (a host-clock boundary less a slack skipped exactly that tick).
 */
const TICK_RAN_SQL =
  "select 1 as ran from job_runs where job = $1 and ran_at >= date_bin(make_interval(mins => $2), now(), timestamptz 'epoch') limit 1";

export interface RunDeps {
  /** The job's own argv, run WITHOUT a shell, so its quoting arrives intact. `runId` (CVL-543) is the attempt's id,
   *  given to the job as CVL_JOB_RUN_ID. `abort` (CVL-633) stops it with SIGTERM when the wrapper is told to stop. */
  spawn: (argv: readonly string[], attempt: number, runId: string, abort?: AbortSignal) => Promise<{ code: number | null; signal: string | null; stderrTail: string }>;
  openDb: () => Promise<PgDriver>;
  record: typeof recordJobRun;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** The connection the job lock is held on, its own (never the marker's); null = no shared database. */
  openLockDb: () => Promise<PgDriver | null>;
  /** CVL-633: writes the run's start row (default recordJobStart). */
  recordStart?: typeof recordJobStart;
  /** CVL-633: calls the handler on SIGTERM or SIGINT to the wrapper; returns the function that stops listening. */
  onSignal?: (handler: (signal: string) => void) => () => void;
  /** CVL-633: calls `fn` once, `ms` from now; returns the function that cancels it (default setTimeout). */
  after?: (ms: number, fn: () => void) => () => void;
}

/** The job's own process: its environment plus CVL_JOB_ATTEMPT and (CVL-543) CVL_JOB_RUN_ID. */
export const defaultSpawn: RunDeps['spawn'] = (argv, attempt, runId, abort) => new Promise((resolve) => {
    const env = { ...process.env, CVL_JOB_ATTEMPT: String(attempt), CVL_JOB_RUN_ID: runId };
    const child = nodeSpawn(argv[0]!, argv.slice(1), { shell: false, stdio: ['inherit', 'inherit', 'pipe'], env, ...(abort ? { signal: abort, killSignal: 'SIGTERM' as const } : {}) });
    let tail = '';
    child.stderr!.on('data', (chunk: Buffer) => {
      process.stderr.write(chunk);
      tail = (tail + chunk.toString('utf8')).slice(-STDERR_TAIL_CHARS * 4);
    });
    child.on('close', (code, signal) => resolve({ code, signal, stderrTail: tail }));
    // An abort (CVL-633) is the wrapper stopping it: its 'close' says how it ended.
    child.on('error', (error) => { if (error.name !== 'AbortError') resolve({ code: 127, signal: null, stderrTail: String(error.message) }); });
  });

/** SIGTERM and SIGINT to the wrapper (CVL-633). Listening replaces Node's default exit, so the job is stopped first.
 *  While the job runs the wrapper is the only listener: vite-node starts a Vite server, and Vite listens for SIGTERM to
 *  close it and process.exit() at once, which ended the wrapper (exit 0) before its marker was written (run by hand,
 *  7 Nov). The listeners from before are put back when the job ends. */
export const defaultOnSignal: NonNullable<RunDeps['onSignal']> = (handler) => {
  const on = (signal: NodeJS.Signals) => handler(signal);
  const theirs = (['SIGTERM', 'SIGINT'] as const).map((s) => [s, process.rawListeners(s)] as const);
  for (const [s] of theirs) { process.removeAllListeners(s); process.on(s, on); }
  return () => {
    for (const [s, listeners] of theirs) {
      process.off(s, on);
      for (const l of listeners) process.on(s, l as NodeJS.SignalsListener);
    }
  };
};

const defaultAfter: NonNullable<RunDeps['after']> = (ms, fn) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

const defaults: RunDeps = {
  spawn: defaultSpawn,
  openDb: () => openDriver(),
  record: recordJobRun,
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  openLockDb: async () => {
    const url = process.env.DATABASE_URL?.trim();
    return url ? new PgNodeDriver(lockPool(url)) : null;
  },
};

/**
 * Runs the command (and once more for RETRY_SERVICES if it failed), under the job lock for LOCKED_SERVICES;
 * returns the exit code the wrapper should exit with. Another runner holding the lock, or this tick already
 * marked: 0, nothing run, nothing written.
 */
export async function runJob(service: string, argv: readonly string[], deps: RunDeps = defaults): Promise<number> {
  const lockJob = LOCKED_SERVICES.has(service) ? lockJobFor(service) : null;
  if (!lockJob) return runAttempts(service, argv, deps);
  const say = (what: string) => console.error(`run-job: ${service} ${what}`);
  const key = jobLockKey(lockJob.job);
  // An object, not a `let`: it is set inside the transaction callback, which TypeScript's narrowing cannot see.
  const run: { state: 'waiting' | 'held-elsewhere' | 'tick-ran' | 'running' | 'done'; exit: number } = { state: 'waiting', exit: 1 };
  let lockDb: PgDriver | null = null;
  try {
    lockDb = await deps.openLockDb();
    if (!lockDb) say('running without the job lock (no DATABASE_URL)');
    await lockDb?.transaction(async (tx) => {
      // The lock's transaction sits idle for the whole run, so a non-zero idle_in_transaction_session_timeout
      // would end it, and the lock with it, mid-run. Said, never fatal: a read that fails is passed over.
      try {
        const timeout = (await tx.query<{ setting: string | null }>(IDLE_TIMEOUT_SQL))[0]?.setting;
        if (timeout && timeout !== '0') {
          say(`warning: idle_in_transaction_session_timeout is ${timeout} on the lock connection; the job lock may be lost on runs longer than that`);
        }
      } catch {
        // Best effort: the lock below is what matters.
      }
      const [row] = await tx.query<{ locked: boolean }>(JOB_LOCK_SQL, [key]);
      if (row?.locked !== true) {
        run.state = 'held-elsewhere';
        return;
      }
      const tick = tickMinutesOf(lockJob.cadence);
      if (tick && (await tx.query(TICK_RAN_SQL, [lockJob.job, tick])).length > 0) {
        run.state = 'tick-ran';
        return;
      }
      await tx.query('select 1'); // drops the parameterised reads' snapshot before the long idle (header)
      run.state = 'running';
      run.exit = await runAttempts(service, argv, deps);
      run.state = 'done';
    });
  } catch (error) {
    // The run itself threw: the transaction rolled back (or its connection is gone), so the lock is released.
    if (run.state === 'running') throw error;
    const why = String((error as Error)?.message ?? error).slice(0, 200);
    if (run.state === 'done') say(`ran; the job lock's connection failed at the end (${why})`);
    if (run.state === 'waiting') say(`could not take the job lock (${why}); running without it`);
  } finally {
    await lockDb?.close().catch(() => {});
  }
  if (run.state === 'held-elsewhere') {
    say(`skipped, another runner holds it (${key})`);
    return 0;
  }
  if (run.state === 'tick-ran') {
    say(`skipped, tick already ran (a ${lockJob.job} marker since the tick began)`);
    return 0;
  }
  return run.state === 'done' ? run.exit : runAttempts(service, argv, deps);
}

async function runAttempts(service: string, argv: readonly string[], deps: RunDeps): Promise<number> {
  const retry = RETRY_SERVICES.has(service);
  const first = await runOnce(service, argv, deps, 1, retry);
  // An interrupted run is not retried: the wrapper is being stopped (CVL-633).
  if (!retry || !first.failed || first.interrupted) return first.exit;
  console.error(`run-job: ${service} failed; one retry in ${RETRY_DELAY_MS / 60_000} min`);
  await deps.sleep(RETRY_DELAY_MS);
  return (await runOnce(service, argv, deps, 2, false)).exit;
}

/** CVL-633: the exit code of a run stopped by `signal` (128 + its number). */
const SIGNAL_EXIT: Record<string, number> = { SIGINT: 130, SIGTERM: 143 };

/** Best effort with a connection of its own: a database that is down is said and never stops the job. */
async function withDb(deps: RunDeps, service: string, what: string, fn: (db: PgDriver) => Promise<void>): Promise<void> {
  let db: PgDriver | null = null;
  try {
    db = await deps.openDb();
    await fn(db);
  } catch (error) {
    console.error(`run-job: ${service} could not record ${what}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  } finally {
    await db?.close().catch(() => {});
  }
}

async function runOnce(service: string, argv: readonly string[], deps: RunDeps, attempt: number, checkCleanExit: boolean): Promise<{ exit: number; failed: boolean; interrupted?: boolean }> {
  const started = deps.now();
  // CVL-543: the attempt's id, `<start ms>:<uuid>`. The job gets it (CVL_JOB_RUN_ID) and the failure marker below
  // names it (counts.claim_holder), so a weekly insight run's site claims end with the attempt that held them.
  const runId = `${started.getTime()}:${randomUUID()}`;
  const job = markerJobFor(service);
  // CVL-633: the start first, so a run killed with its wrapper still leaves a trace.
  if (job) await withDb(deps, service, 'its start', (db) => (deps.recordStart ?? recordJobStart)(db, { job, service, runId, attempt }));
  // CVL-633: told to stop, the wrapper stops the job and writes its failed marker at once (it may not get another chance).
  const abort = new AbortController();
  let interrupted: { signal: string; marker: Promise<void> } | null = null;
  // CVL-633: past its time limit the run is ended the same way, once; a signal after that writes no second row.
  let timedOut: Promise<void> | null = null;
  const stopListening = (deps.onSignal ?? defaultOnSignal)((sig) => {
    if (interrupted || timedOut) return;
    console.error(`run-job: ${service} got ${sig}; stopping the job`);
    const marker = job ? withDb(deps, service, `its interruption by ${sig}`, (db) => deps.record(db, {
      job, outcome: 'failed',
      detail: `interrupted by ${sig} after ${Math.round((deps.now().getTime() - started.getTime()) / 1000)} s (a deploy, a restart or a stop): it did not finish`,
      counts: { interrupted: sig, claim_holder: runId, ...(attempt > 1 ? { attempt } : {}) },
    })) : Promise.resolve();
    interrupted = { signal: sig, marker };
    abort.abort();
  });
  const after = deps.after ?? defaultAfter;
  const limitMin = runLimitMinutesFor(service);
  const cancel: Array<() => void> = [];
  let giveUp = () => {};
  // ponytail: the SIGTERM reaches the spawned process only, and through `npm run` never the job itself (header), so the
  // wrapper gives up after the grace and leaves the job behind. On Railway its exit ends the container. A host that
  // [removed when published: a note that named a real site or a private business detail]
  const gaveUp = new Promise<Awaited<ReturnType<RunDeps['spawn']>>>((resolve) => { giveUp = () => resolve({ code: null, signal: null, stderrTail: '' }); });
  if (job && limitMin) {
    cancel.push(after(limitMin * 60_000, () => {
      if (interrupted || timedOut) return;
      console.error(`run-job: ${service} ran past its ${limitMin} min limit; stopping the job`);
      timedOut = withDb(deps, service, 'that it ran past its limit', (db) => deps.record(db, {
        job, outcome: 'failed', detail: `ran past its ${limitMin} min limit and was stopped: it did not finish`,
        counts: { timed_out: limitMin, claim_holder: runId, ...(attempt > 1 ? { attempt } : {}) },
      }));
      abort.abort();
      cancel.push(after(STOP_GRACE_MS, giveUp));
    }));
  }
  let ran: Awaited<ReturnType<RunDeps['spawn']>>;
  try {
    ran = await Promise.race([deps.spawn(argv, attempt, runId, abort.signal), gaveUp]);
  } finally {
    stopListening();
    for (const c of cancel) c();
  }
  // TypeScript cannot see the timer's assignment either.
  const late = timedOut as Promise<void> | null;
  if (late) {
    await late;
    return { exit: TIMED_OUT_EXIT, failed: true, interrupted: true };
  }
  const { code, signal, stderrTail } = ran;
  // TypeScript cannot see the handler's assignment: read it through a cast.
  const stop = interrupted as { signal: string; marker: Promise<void> } | null;
  if (stop) {
    await stop.marker;
    return { exit: SIGNAL_EXIT[stop.signal] ?? 1, failed: true, interrupted: true };
  }
  const exit = code ?? 1;
  const clean = exit === 0 && !signal;
  // A clean exit is read back only when a retry hangs on it: the job may have marked itself failed.
  if (!job || (clean && !checkCleanExit)) return { exit, failed: !clean };
  let db: PgDriver | null = null;
  try {
    db = await deps.openDb();
    const since = new Date(started.getTime() - CLOCK_SLACK_MS).toISOString();
    // CVL-548: this attempt's own marker only. A marker that names ANOTHER run (counts.claim_holder: a one-workspace
    // weekly run that ended meanwhile) is not this attempt's; one that names no run is read as before (most jobs name none).
    const [mine] = await db.query<{ outcome: string; partial: string | null }>(
      `select outcome, counts->>'partial' as partial from job_runs where job = $1 and ran_at >= $2
          and (counts->>'claim_holder' is null or counts->>'claim_holder' = $3)
        order by ran_at desc limit 1`, [job, since, runId]);
    // CVL-786: a run that marked itself failed AND partial (counts.partial: some units done, some skipped; only
    // insight-weekly writes it) is not retried: a retry redoes every unit and fails on the same one again.
    const partial = mine?.partial === 'true';
    if (clean) return { exit, failed: mine?.outcome === 'failed' && !partial };
    if (mine) return { exit, failed: !partial };
    const how = signal ? `killed by ${signal}` : `exited ${exit}`;
    const tail = stderrTail.replace(/\s+/g, ' ').trim().slice(-STDERR_TAIL_CHARS);
    await deps.record(db, {
      job, outcome: 'failed', detail: `${how} without writing its marker: ${tail || '(no stderr)'}`.slice(0, 2000),
      counts: { claim_holder: runId, ...(attempt > 1 ? { attempt } : {}) },
    });
  } catch (error) {
    // Best effort, and loud: the database may be the thing that is down.
    console.error(`run-job: ${service} failed and its failure could not be recorded: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  } finally {
    await db?.close().catch(() => {});
  }
  return { exit, failed: !clean };
}

if (!process.env.VITEST) {
  // vite-node strips every `--` from the script's argv; the job's own `--` arrive as fleet-start's
  // JOB_DASHDASH and are turned back here (operator-worker crash, 2026-10-19).
  const [service, ...after] = process.argv.slice(2);
  const rest = jobArgvOf(after);
  if (!service || rest.length === 0) {
    console.error('usage: vite-node scripts/run-job.ts <service> -- <command...>');
    process.exit(2);
  }
  process.exit(await runJob(service, rest));
}
