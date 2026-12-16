import type { PgDriver } from './driver';
import {
  INTERRUPTED_ERROR,
  finishRun,
  markMissedRuns,
  type MissedRun,
  type OperatorRunOutcome,
} from './operator-runs';
import { assertRoutingIntegrity, type RunModelConfig } from './operator-routing';
import { sweepStuckProposals, type StuckResolver, type StuckSweepResult } from './proposals';
import { sweepQuota } from './quota';

/**
 * CVL-86 slice 2 — the worker's one sweep, runner injected.
 *
 * The worker calls this through `sweepUntilIdle` (run-once, a Railway cron
 * [removed when published: a note that named a real site or a private business detail]
 * One sweep: page the dead-man first (misses ride the same
 * cadence as work — a sweep that can claim can also notice what never
 * arrived), then claim every scheduled run and execute it through the
 * injected runner. The runner is the substrate seam: the real one boots
 * the Claude Agent SDK behind assertOperatorBoot; tests inject a fake.
 * Nothing here knows what a run DOES — only that it must end in exactly
 * one pinned outcome and can never be left stuck in running.
 */

export interface ClaimedRunInfo {
  id: string;
  workspace_id: string;
  run_type: string;
  /** YYYY-MM-DD, the tenant's calendar day. */
  run_date: string;
  attempt: number;
}

export interface RunnerResult {
  outcome: OperatorRunOutcome;
  error?: string;
  /** What this run has to SAY to the owner, on the days it worked as much as
   *  on the days it did not. A runner with only `error` to return either
   *  files its own success under "what went wrong" or drops it. */
  summary?: string;
  costUsd?: number;
}

export type OperatorRunner = (run: ClaimedRunInfo) => Promise<RunnerResult>;

export interface WorkerSweepResult {
  claimed: number;
  /** Outcome → count for this sweep — only outcomes that actually LANDED. */
  finished: Partial<Record<OperatorRunOutcome, number>>;
  /** Outcomes the attempt fence refused (the row moved under us) — surfaced,
   *  never counted as finished: the worker's telemetry doesn't invent
   *  numbers either. */
  fenced: number;
  missed: MissedRun[];
  /** CVL-173: closed quota windows dropped this sweep. Nothing ever reads a
   *  closed bucket — the ceiling only compares against the current one — so
   *  without this the counter table is append-and-forget. It rides the worker's
   *  existing cadence rather than earning a cron entry of its own. */
  quotaWindowsDropped: number;
  /** CVL-119's crash sweep, run on the same cadence and for the same reason
   *  as the dead-man: an apply interrupted mid-flight leaves a row nothing
   *  else will ever move. */
  stuckProposals: StuckSweepResult;
  /** CVL-1033: runs this sweep stopped waiting for (the run limit, or the sweep's or pass's limit with a run in hand). */
  timedOut: number;
  /** CVL-1033: runs claimed but not started when a limit was reached, put back to 'scheduled' with their attempt. */
  released: number;
  /** CVL-1033: which limit ended this sweep early; null when it ran every claim. */
  stoppedBy: 'sweep' | 'pass' | null;
}

/**
 * CVL-1033 — THE WORKER'S OWN TIME LIMITS. On 23 Nov 2026 the first sweep never finished: nothing was printed for six
 * hours and run-job stopped the pass at its 360 min limit (CVA-236), with no record of what was done or left. The most
 * likely cause is the rank passes' 90-poll wait that CVL-998 fixed (rank-cron starvation, 24 Nov); these limits are
 * the defence whatever the cause, so one slow run can never again cost every site its week.
 *
 * [removed when published: a note that named a real site or a private business detail]
 *          26 Nov; single-market sites took 2–22 min after CVL-998), with an ~85% margin. One market alone may wait
 *          90 polls × 60 s (POLL_MAX_ATTEMPTS, apps/web/lib/dataforseo-rank-tasks.ts), so a per-market limit would
 *          cut healthy multi-market runs. ponytail: one constant for every run; a limit scaled by the run's markets
 *          (and its weekly deep pass, which waits a second time) needs the lane's own budget AND a per-run lease.
 *          It sits 30 min below the lease (RUN_LEASE_MINUTES 270), but the lease runs from the CLAIM, and a sweep claims
 *          up to 20 runs at once: only its first run starts at its claim. A later run of the same sweep can still be
 *          waited for (up to the 300 min sweep limit) past its own lease. Nothing closes it then, because this pass's
 *          own dead-man has already run; only a second pass started by hand at the same time could, and the attempt
 *          fence would then refuse the first pass's finish. ponytail: stamp the claim when each run starts if a second
 *          concurrent pass ever becomes normal.
 *   sweep  300 min: one run at its limit, and room for the pass's own end.
 *   pass   330 min: 30 min under run-job's 360 min limit for a daily job (scripts/run-job.ts RUN_LIMIT_MINUTES), so the
 *          worker always reaches its own job_runs row instead of being stopped mid-run.
 *
 * Reaching a limit STOPS WAITING; it cannot stop the work. The run's promise is left behind (the worker exits when the
 * pass ends) and anything it would still write is refused by the attempt fence: finishRun and addRunCost only move a
 * row that is 'running' on the same attempt, and the row is closed 'failed' here first.
 */
export const OPERATOR_RUN_LIMIT_MS = 240 * 60_000;
export const OPERATOR_SWEEP_LIMIT_MS = 300 * 60_000;
export const OPERATOR_PASS_LIMIT_MS = 330 * 60_000;

export interface SweepLimits {
  /** The longest the sweep waits for one run. */
  runMs?: number;
  /** ms epoch (of `clock`) at which the sweep stops: no new run starts, the run in hand is failed. */
  endsAt?: number;
  /** Which limit `endsAt` is, for the record. */
  by?: 'sweep' | 'pass';
  clock?: () => number;
}

const minutes = (ms: number) => Math.round(ms / 60_000);

/** The runner's answer, or a failed outcome once `waitMs` has passed. The timer is cleared either way. No finite
 *  limit, no timer: Node runs a setTimeout of Infinity (or past 2^31 - 1 ms) after 1 ms, which would fail every run. */
async function withinLimit(run: Promise<RunnerResult>, waitMs: number, reason: string): Promise<{ result: RunnerResult; late: boolean }> {
  if (!Number.isFinite(waitMs)) return { result: await run, late: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<{ result: RunnerResult; late: boolean }>((resolve) => {
    timer = setTimeout(() => resolve({ result: { outcome: 'failed', error: reason }, late: true }), Math.max(0, waitMs));
  });
  try {
    return await Promise.race([run.then((result) => ({ result, late: false })), limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** A claimed run nobody started goes back as it was before the claim. Fenced like finishRun: only the row this sweep
 *  holds, on the attempt it was given. */
async function releaseRun(db: PgDriver, run: ClaimedRunInfo): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `UPDATE operator_runs SET status = 'scheduled', attempt = attempt - 1, updated_at = now()
      WHERE id = $1 AND status = 'running' AND attempt = $2 RETURNING id`,
    [run.id, run.attempt],
  );
  return rows.length > 0;
}

/** Bounds one sweep — a backlog burns down across sweeps rather than
 *  holding a single sweep (and its dead-man cadence) hostage. */
const SWEEP_CLAIM_CAP = 20;

export async function workerSweep(
  db: PgDriver,
  runner: OperatorRunner,
  nowIso: string,
  opts?: {
    /** Determines whether an interrupted vendor mutation actually landed.
     *  Without it the sweep REPORTS stuck rows and changes none of them —
     *  we will not guess at a mutation we cannot observe. */
    resolveStuck?: StuckResolver;
    /** CVL-1033: none given, none applied (the long-standing behaviour, for callers that bound themselves). */
    limits?: SweepLimits;
  },
): Promise<WorkerSweepResult> {
  const missed = await markMissedRuns(db, nowIso);
  const stuckProposals = await sweepStuckProposals(db, nowIso, opts?.resolveStuck);
  const quotaWindowsDropped = await sweepQuota(db, 8, new Date(nowIso));

  // ONE statement selects and claims: scheduled-only at the moment of the
  // flip, so a row another worker already ran to `failed` can never be
  // auto-reclaimed from a stale snapshot (the single transport-class rerun
  // is a decision, not a loop — claimRun's wider source set serves THAT
  // path, never this one). SKIP LOCKED keeps two workers from queueing on
  // the same rows.
  //
  // CVL-1033: WITH ONE EXCEPTION, TAKEN ONCE. A row the dead-man closed above (markMissedRuns → closeInterruptedRuns:
  // still 'running' RUN_LEASE_MINUTES after its claim, so the process behind it was stopped) is 'failed' with exactly
  // INTERRUPTED_ERROR, and its first attempt never ended. It is taken again while attempt < 2: the re-take makes it 2,
  // so it is never taken a third time and the sweep still goes idle. A run this worker failed at a limit carries its
  // own reason, never this one, so it is not re-taken (it would wait the same way again). Buying twice: a rank pass
  // resumes against the tasks it already posted (never-repost fence); usage is one row per run (operator-meter); with
  // narration on, the model call can be bought once more, under the tenant's daily ceiling.
  const claimedRuns = await db.query<ClaimedRunInfo>(
    `UPDATE operator_runs
        SET status = 'running', attempt = attempt + 1,
            claimed_at = now(), updated_at = now()
      WHERE id IN (
        SELECT id FROM operator_runs
         WHERE (status = 'scheduled' OR (status = 'failed' AND error = $1 AND attempt < 2))
           -- CVL-534: the SEO sweep's Search Console re-run markers (apps/web/seo-flow-cron.mjs) are not runs to do.
           AND run_type NOT LIKE 'seo\\_gsc\\_rerun:%'
         ORDER BY created_at ASC
         LIMIT ${SWEEP_CLAIM_CAP}
         FOR UPDATE SKIP LOCKED
      )
      RETURNING id, workspace_id, run_type,
                to_char(run_date, 'YYYY-MM-DD') AS run_date, attempt`,
    [INTERRUPTED_ERROR],
  );

  const finished: Partial<Record<OperatorRunOutcome, number>> = {};
  let fenced = 0;
  let timedOut = 0;
  let released = 0;
  let stoppedBy: WorkerSweepResult['stoppedBy'] = null;
  const lim = opts?.limits ?? {};
  const clock = lim.clock ?? Date.now;
  const endsAt = lim.endsAt ?? Infinity;
  const runMs = lim.runMs ?? Infinity;
  for (const [i, run] of claimedRuns.entries()) {
    const left = endsAt - clock();
    if (left <= 0) {
      // CVL-1033: the sweep's (or pass's) limit is reached between runs: nothing more starts, and what was claimed
      // goes back unbought.
      stoppedBy = lim.by ?? 'sweep';
      for (const rest of claimedRuns.slice(i)) if (await releaseRun(db, rest)) released += 1;
      break;
    }
    const byRun = runMs <= left;
    const reason = byRun
      ? `ran past its ${minutes(runMs)} min run limit; the operator worker stopped waiting for it and moved on`
      : `stopped at the operator worker's ${lim.by ?? 'sweep'} limit before it finished`;
    let result: RunnerResult;
    let late = false;
    try {
      // The runner is called inside the try: one that throws before returning a promise is a failed attempt too.
      ({ result, late } = await withinLimit(Promise.resolve().then(() => runner(run)), Math.min(runMs, left), reason));
    } catch (error) {
      // A runner crash is a failed attempt with its message bounded —
      // never a row stuck in running, never an unhandled sweep abort.
      result = {
        outcome: 'failed',
        error: error instanceof Error ? error.message : String(error),
      };
    }
    if (late) timedOut += 1;
    const landed = await finishRun(db, run.id, run.attempt, result.outcome, {
      error: result.error,
      summary: result.summary,
      costUsdDelta: result.costUsd ?? 0,
    });
    if (landed) finished[result.outcome] = (finished[result.outcome] ?? 0) + 1;
    else fenced += 1;
    if (late && !byRun) {
      stoppedBy = lim.by ?? 'sweep';
      for (const rest of claimedRuns.slice(i + 1)) if (await releaseRun(db, rest)) released += 1;
      break;
    }
  }
  return { claimed: claimedRuns.length, finished, fenced, missed, stuckProposals, quotaWindowsDropped, timedOut, released, stoppedBy };
}

/**
 * MVP launch D11 — the run-once worker: sweep until a sweep claims nothing, then
 * return, so the caller can exit and a cron host stops billing for it.
 *
 * IT TERMINATES BECAUSE OF THE STATE MACHINE, not because of a counter. A sweep
 * claims only `scheduled` rows, the claim itself moves each one to `running`,
 * and no transition in operator-runs.ts leads back to `scheduled` — so every
 * sweep that claims shrinks the set the next one can see. A sweep that THROWS
 * is not caught here: run-once has no "next interval" to hope for, and an exit
 * code is the only thing a cron host reads.
 *
 * `now` is called per sweep rather than once: the dead-man inside each sweep
 * judges windows against the clock, and a backlog can take minutes.
 */
export async function sweepUntilIdle(
  db: PgDriver,
  runner: OperatorRunner,
  now: () => string = () => new Date().toISOString(),
  opts?: Omit<NonNullable<Parameters<typeof workerSweep>[3]>, 'limits'>,
  /** CVL-1033: the worker passes the OPERATOR_*_LIMIT_MS; none given, none applied. A sweep that stops at a limit
   *  ends the pass: no new sweep starts. */
  limits?: { runMs?: number; sweepMs?: number; passMs?: number; clock?: () => number },
): Promise<WorkerSweepResult[]> {
  const clock = limits?.clock ?? Date.now;
  const passEnds = clock() + (limits?.passMs ?? Infinity);
  const sweeps: WorkerSweepResult[] = [];
  for (;;) {
    const sweepEnds = clock() + (limits?.sweepMs ?? Infinity);
    const sweep = await workerSweep(db, runner, now(), {
      ...opts,
      limits: { runMs: limits?.runMs, clock, endsAt: Math.min(sweepEnds, passEnds), by: passEnds <= sweepEnds ? 'pass' : 'sweep' },
    });
    sweeps.push(sweep);
    if (sweep.claimed === 0 || sweep.stoppedBy) return sweeps;
  }
}

/** Runs still waiting to be done: 'scheduled' rows the sweep would claim (the re-run markers are not runs). */
export async function runsLeft(db: PgDriver): Promise<number> {
  const [row] = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM operator_runs WHERE status = 'scheduled' AND run_type NOT LIKE 'seo\\_gsc\\_rerun:%'`,
  );
  return row?.n ?? 0;
}

/** The worker's cron line is '30 4 * * 1' (scripts/railway-fleet.mjs, job-registry.mjs): Monday 04:30 UTC. */
export function nextWeeklyPass(nowMs: number): number {
  const d = new Date(nowMs);
  const at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + ((8 - d.getUTCDay()) % 7), 4, 30);
  return at > nowMs ? at : at + 7 * 86_400_000;
}

/**
 * The job_runs detail of a pass a limit stopped, or null when none did. A released run is 'scheduled' again: the next
 * pass claims it, weekly or by hand (`--once` without `--schedule` sweeps the same rows; a rank pass resumes
 * against the tasks it already posted, never posting them again).
 */
export function passDetail(sweeps: readonly WorkerSweepResult[], left: number, nowMs: number): string | null {
  const stop = sweeps.find((s) => s.stoppedBy)?.stoppedBy;
  if (!stop) return null;
  const done = sweeps.reduce((n, s) => n + Object.values(s.finished).reduce((a, b) => a + (b ?? 0), 0), 0);
  const limit = minutes(stop === 'pass' ? OPERATOR_PASS_LIMIT_MS : OPERATOR_SWEEP_LIMIT_MS);
  const next = new Date(nextWeeklyPass(nowMs)).toISOString().slice(0, 10);
  return `stopped at the ${limit} min ${stop} limit: ${done} done, ${left} left, next pass Monday ${next} 04:30 UTC (the weekly schedule) or a pass by hand`;
}

/**
 * Amendments #2/#3: an agent that booted without its rules produces
 * confident output while ignoring every honesty law, and an overflowing
 * skill listing silently truncates descriptions least-invoked-first (on a
 * fresh scheduled run, EVERY skill is least-invoked). Both are asserted at
 * boot, before any run executes — a bare boot is a loud abort, not a run.
 */
/** ONE skill since 2026-08-25, when `cvl-seo-operator`, `cvl-paid-operator` and
 *  `cvl-cro-operator` merged into it. This list kept naming the two that no
 *  longer exist, so the gate refused EVERY start — found 2026-09-20, the day the
 *  owner switched the daily agent on, because nothing had started it since.
 *  packages/db/tests/operator-daily.test.ts holds the names to the tree. */
export const REQUIRED_OPERATOR_SKILLS = ['cvl-conversion-operator'] as const;

/** ~1% of a 200k-token context ≈ 2k tokens ≈ 8k characters of listing —
 *  the ceiling the harness truncates toward; staying under it means no
 *  description is ever dropped. */
export const OPERATOR_SKILL_LISTING_BUDGET_CHARS = 8_000;

export interface OperatorBootInfo {
  /** Skill names visible in the agent's system:init listing (plus any
   *  filesystem-probed non-user-invocable ones the caller appends). */
  skills: string[];
  /** Total characters of the skill listing as the agent received it. */
  skillListingChars: number;
}

export function assertOperatorBoot(
  info: OperatorBootInfo,
  opts?: {
    requiredSkills?: readonly string[];
    maxListingChars?: number;
    /** Test hook; production boots against the live routing map. */
    routing?: Record<string, RunModelConfig>;
  },
): void {
  // Routing integrity is part of the SAME boot gate: a config edit that
  // violates an owner ban (unsupervised model, SEO-barred model, starved
  // output, ungated premium) is a boot-time explosion, not a quiet reroute.
  assertRoutingIntegrity(opts?.routing);
  const required = opts?.requiredSkills ?? REQUIRED_OPERATOR_SKILLS;
  const budget = opts?.maxListingChars ?? OPERATOR_SKILL_LISTING_BUDGET_CHARS;
  const loaded = new Set(info.skills);
  const missing = required.filter((name) => !loaded.has(name));
  if (missing.length > 0) {
    throw new Error(
      `operator boot refused: required skills not loaded: ${missing.join(', ')} — ` +
        'the agent would run without its honesty rules',
    );
  }
  if (info.skillListingChars > budget) {
    throw new Error(
      `operator boot refused: skill listing is ${info.skillListingChars} chars ` +
        `(budget ${budget}) — descriptions would be truncated or dropped silently`,
    );
  }
}
