import type { PgDriver } from './driver';
import { settleLandedRankRuns } from './rank-run-settle';

/**
 * CVL-86 slice 1 — the operator-run substrate's store.
 *
 * THE STATE MACHINE LIVES IN THE GUARDS. Every transition is a single
 * UPDATE whose WHERE clause admits only the legal source states — an
 * illegal transition matches zero rows and answers false/null, it never
 * throws and never half-applies. published / failed_fidelity /
 * aborted_script / missed are terminal by construction: no guard admits
 * them as a source.
 *
 *   scheduled ──claim──▶ running ──finish──▶ published        (terminal)
 *        │                  │               failed_fidelity    (terminal)
 *        │                  │               aborted_script     (terminal)
 *        │                  │               failed        ──claim──▶ running
 *        │                  │               halted_budget ──claim──▶ running
 *        │                  └──lease over──▶ failed (interrupted: its process is gone)
 *        └──dead-man──▶ missed (terminal)
 *
 * The rerun REUSES the row (attempt counts up, costs accumulate) — the
 * uniqueness on (workspace, run_type, run_date) is the attach rule and
 * the dead-man's idempotency key at once.
 */

export const OPERATOR_RUN_STATUSES = [
  'scheduled',
  'running',
  'published',
  'failed_fidelity',
  'failed',
  'halted_budget',
  'aborted_script',
  'missed',
  // 0402: nothing to do (a rank batch with no tracked keywords). Terminal, never re-claimed.
  'skipped',
] as const;

export type OperatorRunStatus = (typeof OPERATOR_RUN_STATUSES)[number];

/** What finish() may land — the outcomes of a running attempt. */
export type OperatorRunOutcome =
  | 'published'
  | 'failed_fidelity'
  | 'failed'
  | 'halted_budget'
  | 'aborted_script'
  | 'skipped';

/** The re-claimable sources: a fresh schedule, a transport-class failure,
 *  a budget halt the owner lifted. */
const CLAIMABLE = "('scheduled', 'failed', 'halted_budget')";

/**
 * The tenant-local calendar day for an instant — run_date's one definition.
 * en-CA formats as YYYY-MM-DD; an unknown zone throws RangeError, which
 * upsertTenantSchedule turns into a typed refusal at write time.
 */
export function runDateFor(nowIso: string, ianaTimezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ianaTimezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(nowIso));
}

export interface EnsuredRun {
  id: string;
  status: OperatorRunStatus;
  /** true = the row already existed (a duplicate fire attached to it). */
  attached: boolean;
}

/** Create the day's run row, or attach to the one that already exists. */
export async function ensureScheduledRun(
  db: PgDriver,
  workspaceId: string,
  runType: string,
  runDate: string,
): Promise<EnsuredRun> {
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO operator_runs (workspace_id, run_type, run_date)
     VALUES ($1, $2, $3::date)
     ON CONFLICT (workspace_id, run_type, run_date) DO NOTHING
     RETURNING id`,
    [workspaceId, runType, runDate],
  );
  const rows = await db.query<{ id: string; status: OperatorRunStatus }>(
    `SELECT id, status FROM operator_runs
      WHERE workspace_id = $1 AND run_type = $2 AND run_date = $3::date`,
    [workspaceId, runType, runDate],
  );
  const row = rows[0];
  if (!row) throw new Error('ensureScheduledRun: row vanished between insert and read');
  return { id: row.id, status: row.status, attached: inserted.length === 0 };
}

/**
 * THE SCHEDULED READ. Weekly since S20; nightly from MVP launch D11
 * (owner, 2026-09-20) until then.
 *
 * WHY IT MOVED. The nightly class narrated a fresh crawl of the tenant's site
 * every night, and a site nobody is working on does not change every night —
 * so six of seven runs paid a model to report that nothing had changed, and
 * the owner's inbox learned to ignore the seventh. The cadence is written down
 * once, in `LANE_CADENCE` (seo-cycle.ts), and this constant follows it.
 *
 * ITS OWN CLASS, AND NOT `seo_weekly_report`. That was the first attempt and
 * it collided: `seo_weekly_report` is the class the OWNER's Ask card posts to
 * `/connect/operator/schedule`, and `ensureScheduledRun` attaches on
 * (workspace, run_type, run_date) — so on any Monday, an owner pressing
 * "generate the SEO report" would have attached to the scheduled run that had
 * already finished that morning, and nothing would have happened. The two
 * doors need two names. `seo_nightly_digest` could not collide, which is why
 * the bug did not exist before the schedule moved.
 *
 * It shares the read pack, the spine, the providers and the declared gaps with
 * both SEO classes — nothing about what the run DOES is new here, only when it
 * is created and which name the row carries. `seo_nightly_digest` stays a
 * known class so the rows already in the table still narrate and read back.
 *
 * It is still the one narrated class whose pack runs with nothing connected —
 * [removed when published: a note that named a real site or a private business detail]
 * connection would pay a model to say so.
 */
export const SCHEDULED_OPERATOR_RUN_TYPE = 'seo_scheduled_report';

/** The nightly class this replaced. Kept as a name so the rows written before
 *  S20 are still a known run type rather than an unrecognised string. */
export const RETIRED_NIGHTLY_RUN_TYPE = 'seo_nightly_digest';

/**
 * One `scheduled` row per workspace whose tag is SENDING, and the definition is
 * not invented here: it is `cvl_install_verify`'s (apps/mcp-server/lib/tools/
 * core.ts) and the Install room's — at least one event that is not our own
 * visit, in the last 24 hours. A workspace that never installed the tag, or
 * whose tag went quiet, gets no row: there is nothing to read, and a run would
 * spend the tenant's daily ceiling on narrating an empty day.
 *
 * Idempotent on the same uniqueness `ensureScheduledRun` attaches by, so a cron
 * host that fires twice schedules once — and, because the uniqueness is
 * (workspace, run_type, run_date), a weekly job that is re-run by hand on the
 * same Monday attaches to the row it already made rather than buying a second
 * week. Answers the workspaces it scheduled
 * THIS call. What bounds the spend is not here: the pipeline's pre-flight reads
 * the per-workspace daily cap (operator-budget.ts) before any vendor call.
 */
export async function scheduleRuns(
  db: PgDriver,
  runDate: string,
  nowIso: string,
  runType: string = SCHEDULED_OPERATOR_RUN_TYPE,
): Promise<string[]> {
  const rows = await db.query<{ workspace_id: string }>(
    `INSERT INTO operator_runs (workspace_id, run_type, run_date)
     SELECT w.id, $1, $2::date FROM workspaces w
      WHERE EXISTS (
        SELECT 1 FROM events_v2 e
         WHERE e.workspace_id = w.id AND NOT e.is_internal
           AND e.occurred_at > $3::timestamptz - interval '24 hours')
     ON CONFLICT (workspace_id, run_type, run_date) DO NOTHING
     RETURNING workspace_id`,
    [runType, runDate, nowIso],
  );
  return rows.map((r) => r.workspace_id);
}

/**
 * The worker takes the run: scheduled/failed/halted_budget → running, attempt
 * counts up. Null = nothing claimable (already running, terminal, or gone) —
 * which is also the concurrent-claim guard: two workers race, one wins.
 */
export async function claimRun(
  db: PgDriver,
  runId: string,
): Promise<{ id: string; attempt: number } | null> {
  const rows = await db.query<{ id: string; attempt: number }>(
    `UPDATE operator_runs
        SET status = 'running', attempt = attempt + 1,
            claimed_at = now(), updated_at = now()
      WHERE id = $1 AND status IN ${CLAIMABLE}
      RETURNING id, attempt`,
    [runId],
  );
  return rows[0] ?? null;
}

/**
 * Land a running attempt's outcome. False = the transition was illegal
 * (not running, already terminal, or ATTEMPT-FENCED: the caller's attempt
 * is not the one running — a worker that died mid-attempt must never close
 * or meter the attempt that superseded it) and NOTHING moved. Costs
 * accumulate across attempts; the error is a bounded message, never a
 * payload. `attempt` is what claimRun answered this worker.
 *
 * `summary` is the OWNER-FACING sentence of an attempt that reached one,
 * and it is separate from `error` for the reason a reader needs: a run that
 * worked is not an error. A runner with only `error` to write into either
 * mislabels its own success or throws it away, and CVL-96's rank batch threw
 * it away on every day the batch worked.
 *
 * THE TWO BOUNDS ARE DIFFERENT SIZES BECAUSE THEY BOUND DIFFERENT THINGS.
 * `error` may carry vendor text and is clipped hard, mid-word if it comes to
 * that: it is diagnostics. `summary` is composed by a runner out of whole
 * clauses and is read by an owner, so it is clipped BY CLAUSE — see
 * `clipSummary`. The bound was set from CVL-96's `batchSentence`, whose
 * every-clause worst case measures well under it; a 500-character bound
 * persisted the summary of a day we know we cannot fully account for with no
 * money statement in it at all, and overflow started at a single unknown post
 * (527 characters).
 */
const SUMMARY_MAX_CHARS = 4_000;

/**
 * A CLAUSE IS DELIVERED WHOLE OR NOT AT ALL, AND WHAT THE BOUND TOOK IS SAID.
 *
 * This bound used to be a `slice`, on the premise — stated in the doc-comment
 * above it — that "clipping it does not shorten a sentence, it removes a
 * clause, and it removes the LAST one". That premise held only while every
 * runner's clauses were short enough that the cut could not land inside one.
 * CVL-96's competitor loop falsifies it: MEASURED, one fresh competitor line is
 * 443 characters, the summary crosses 4,000 at six promoted competitors, and a
 * character cut lands mid-clause — delivering a Labs position claim without the
 * age clause that closes its line, which is the one thing that makes the claim
 * sayable at all (manual §5(d)).
 *
 * So the cut falls back to the last clause gap at or before the bound.
 *
 * AND IT IS DISCLOSED, because a clean cut is still a deletion. At twenty
 * promoted competitors the bound took ten rivals' lines and the paragraph ended
 * mid-list reading as the whole report — which is precisely the silence
 * `heldUntilWeekly` is built to prevent, reintroduced one layer down. A composer
 * cannot add this clause: it does not know the bound and must not, so the only
 * thing that can say how much went is the thing that took it. The disclosure's
 * own room comes out of the bound BEFORE the cut, because a note appended past
 * it is the overflow it is disclosing.
 *
 * THE COUNT IS OF SENTENCES rather than of competitors or of clauses, because
 * sentences are what this function can see. A number it could only guess at
 * would be the invented figure the whole seam exists to refuse.
 *
 * NEVER EMPTY FOR A NON-EMPTY SUMMARY. It used to return '' when no gap fell
 * inside the bound; `finishRun` then wrote NULL, `summary = COALESCE($6,
 * summary)` kept whatever the PREVIOUS attempt had written, and that older
 * paragraph was served as this attempt's. A single clause too long to deliver
 * whole now leaves the disclosure standing alone.
 *
 * ponytail: `'. '` is the gap, because every runner in this repo joins whole
 * sentences with a single space and no sentence here ends in `?` or `!`. The
 * upgrade path, the day one does, is a character class — not a sentence
 * tokeniser, and not a longer column.
 */
const droppedNote = (sentences: number): string =>
  `This report was longer than we can store, so the last ${sentences} ` +
  `${sentences === 1 ? 'sentence is' : 'sentences are'} missing.`;

const sentenceCount = (text: string): number => (text === '' ? 0 : text.split('. ').length);

export function clipSummary(summary: string, maxChars = SUMMARY_MAX_CHARS): string {
  if (summary.length <= maxChars) return summary;
  const total = sentenceCount(summary);
  // Reserved against the WIDEST note this summary could need — the one naming
  // every sentence in it — so the note that is actually written can only be
  // shorter than the room set aside for it.
  const room = maxChars - droppedNote(total).length - 1;
  // room + 1 so a gap whose full stop is the LAST character that fits is still
  // a gap: its space sits one past the room and is dropped with the rest.
  const cut = room > 0 ? summary.slice(0, room + 1).lastIndexOf('. ') : -1;
  const kept = cut === -1 ? '' : summary.slice(0, cut + 1);
  const note = droppedNote(total - sentenceCount(kept));
  return kept === '' ? note : `${kept} ${note}`;
}

export async function finishRun(
  db: PgDriver,
  runId: string,
  attempt: number,
  outcome: OperatorRunOutcome,
  opts?: { error?: string; summary?: string; costUsdDelta?: number },
): Promise<boolean> {
  const summary = opts?.summary ? clipSummary(opts.summary) : '';
  const rows = await db.query<{ id: string }>(
    `UPDATE operator_runs
        SET status = $3, finished_at = now(), updated_at = now(),
            error = COALESCE($4, error),
            summary = COALESCE($6, summary),
            cost_usd = cost_usd + $5
      WHERE id = $1 AND status = 'running' AND attempt = $2
      RETURNING id`,
    [
      runId,
      attempt,
      outcome,
      opts?.error ? opts.error.slice(0, 500) : null,
      opts?.costUsdDelta ?? 0,
      summary === '' ? null : summary,
    ],
  );
  return rows.length > 0;
}

/** Meter spend onto a RUNNING attempt (vendor cost fields + LLM spend —
 *  the credit-charging input). Attempt-fenced like finishRun: a row not
 *  running — or running a NEWER attempt — never grows. */
export async function addRunCost(
  db: PgDriver,
  runId: string,
  attempt: number,
  deltaUsd: number,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `UPDATE operator_runs
        SET cost_usd = cost_usd + $3, updated_at = now()
      WHERE id = $1 AND status = 'running' AND attempt = $2
      RETURNING id`,
    [runId, attempt, deltaUsd],
  );
  return rows.length > 0;
}

/** Per-tenant, per-run_type window. The timezone is validated HERE, at
 *  write time, against BOTH engines that will evaluate it — Node's ICU
 *  (runDateFor) and Postgres (the dead-man's AT TIME ZONE). The tzdata
 *  surfaces differ, and one un-evaluable row would abort the whole sweep
 *  for every tenant — a schedule the dead-man cannot evaluate must never
 *  exist. */
export async function upsertTenantSchedule(
  db: PgDriver,
  workspaceId: string,
  runType: string,
  windowOpen: string,
  ianaTimezone: string,
): Promise<void> {
  try {
    runDateFor(new Date(0).toISOString(), ianaTimezone);
    await db.query(`SELECT $1::timestamptz AT TIME ZONE $2`, [
      new Date(0).toISOString(),
      ianaTimezone,
    ]);
  } catch {
    throw new Error(`upsertTenantSchedule: unknown IANA timezone: ${ianaTimezone}`);
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(windowOpen)) {
    throw new Error(`upsertTenantSchedule: window_open must be HH:MM, got ${windowOpen}`);
  }
  await db.exec(
    `INSERT INTO tenant_schedules (workspace_id, run_type, window_open, iana_timezone)
     VALUES ($1, $2, $3::time, $4)
     ON CONFLICT (workspace_id, run_type) DO UPDATE SET
       window_open = excluded.window_open,
       iana_timezone = excluded.iana_timezone,
       updated_at = now()`,
    [workspaceId, runType, windowOpen, ianaTimezone],
  );
}

export interface MissedRun {
  workspace_id: string;
  run_type: string;
  /** The TENANT's calendar day that was missed. */
  run_date: string;
  /** The day's attempt STARTED and its process stopped: closed `failed`, still claimable. */
  interrupted?: true;
}

/**
 * THE LEASE: HOW LONG A CLAIM MAY STAND WITH NO FINISH BEHIND IT. A killed
 * process never reaches its `catch`, so nothing closes its row (2026-10-05: a
 * [removed when published: a note that named a real site or a private business detail]
 * Two hours, from the longest run there was: the rank batch's poll budget is 90
 * minutes (dataforseo-rank-batch.ts), and production's longest rows were exactly
 * that (2026-09-24, 02:03→03:33 and 03:33→05:03). If a process somehow still
 * runs past it, the attempt fence keeps it from closing or metering the row.
 *
 * CVL-1033: 270 MINUTES, because two hours closed LIVE runs. A site with several markets runs them one after another
 * [removed when published: a note that named a real site or a private business detail]
 * rank-cron starts at 02:00 every day; the operator worker's first sweep at 04:30 on Mondays runs this close, so a
 * rank-cron run claimed before ~02:30 and still going at 04:30 was closed 'failed' as interrupted and its own finish
 * [removed when published: a note that named a real site or a private business detail]
 * the worker's own run limit (OPERATOR_RUN_LIMIT_MS, 240 min), so the dead-man never closes a run anyone is still
 * waiting for. The cost: a run whose process really died is closed (and can be taken again) after 4.5 h, not 2.
 */
export const RUN_LEASE_MINUTES = 270;

export interface InterruptedRun {
  id: string;
  workspace_id: string;
  run_type: string;
  run_date: string;
  attempt: number;
  claimed_at: string;
}

/** Diagnostics, not an owner sentence: `error` is clipped and read by us. */
export const INTERRUPTED_ERROR =
  `interrupted: still running ${RUN_LEASE_MINUTES} minutes after its claim, so the process ` +
  'running it stopped before it finished (a deploy or restart stops a cron mid-run)';
const INTERRUPTED_WHERE = `status = 'running'
    AND claimed_at < COALESCE($1::timestamptz, now()) - interval '${RUN_LEASE_MINUTES} minutes'
    AND ($2::text IS NULL OR run_type = $2) AND ($3::uuid IS NULL OR workspace_id = $3::uuid)`;
const INTERRUPTED_COLUMNS = `id, workspace_id, run_type, to_char(run_date, 'YYYY-MM-DD') AS run_date,
    attempt, to_char(claimed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS claimed_at`;

/** `nowIso` is the clock the lease is judged by; the database's own when omitted. */
interface InterruptedScope { runType?: string; workspaceId?: string; nowIso?: string }
const scopeParams = (s: InterruptedScope) => [s.nowIso ?? null, s.runType ?? null, s.workspaceId ?? null];

/** The rows whose lease is over, read and left alone — what a dry run reports. */
export async function findInterruptedRuns(db: PgDriver, scope: InterruptedScope = {}): Promise<InterruptedRun[]> {
  return db.query<InterruptedRun>(
    `SELECT ${INTERRUPTED_COLUMNS} FROM operator_runs WHERE ${INTERRUPTED_WHERE} ORDER BY run_date, workspace_id`,
    scopeParams(scope),
  );
}

/**
 * Close every run whose lease is over, and answer them for the alarm. `failed`,
 * not `missed`: the attempt did start, and `missed` is terminal — it would
 * strand a day a re-run can still finish without buying twice (what was posted
 * is collected, never re-posted). `finished_at` stays empty: nobody saw it stop.
 */
export async function closeInterruptedRuns(db: PgDriver, scope: InterruptedScope = {}): Promise<InterruptedRun[]> {
  // Touch-ups #25: a rank run whose results all landed is closed done first.
  await settleLandedRankRuns(db, { ...scope, leaseMinutes: RUN_LEASE_MINUTES });
  return db.query<InterruptedRun>(
    `UPDATE operator_runs SET status = 'failed', error = $4, updated_at = now()
      WHERE ${INTERRUPTED_WHERE} RETURNING ${INTERRUPTED_COLUMNS}`,
    [...scopeParams(scope), INTERRUPTED_ERROR],
  );
}

/**
 * The dead-man's switch, one sweep: for every schedule whose window opened
 * more than 30 minutes ago ON THE TENANT'S OWN CALENDAR with no attempt
 * running (or done), record `missed` and report it for alerting.
 *
 * Two shapes are missed: no row at all (the scheduler itself never fired —
 * the silent-failure killer this exists for), and a row stuck in
 * `scheduled` (the worker never claimed). A row that reached running —
 * whatever happened after — is that day's attempt and is NOT missed. But a
 * row still `running` past `RUN_LEASE_MINUTES` has no process behind it: it is
 * closed `failed` (claimable) and reported with `interrupted: true`, for every
 * run type, whether or not it has a schedule — the rank lane has none.
 * Idempotent by the same uniqueness the attach rule uses: the second sweep
 * reports nothing.
 *
 * The sweep evaluates TODAY AND YESTERDAY on the tenant calendar: a window
 * near local midnight (and any sweep outage that straddles it) would
 * otherwise be structurally invisible forever — the exact silent loss this
 * switch exists to kill. The staleness bound (window + 24h30m) keeps a
 * first sweep after onboarding or a long outage from back-filling
 * historical misses as a page-storm.
 */
export async function markMissedRuns(db: PgDriver, nowIso: string): Promise<MissedRun[]> {
  // The window instant for a given tenant-calendar day: (today-in-zone −
  // offset) + window_open, interpreted back in that zone.
  const dayDate = `(($1::timestamptz AT TIME ZONE s.iana_timezone)::date - d.off)`;
  const windowInstant = `((${dayDate} + s.window_open) AT TIME ZONE s.iana_timezone)`;
  // A schedule can only be missed AFTER it existed — without the created_at
  // bound, onboarding at 10:00 with a 06:00 window would page two misses
  // (yesterday's and today's) for days the promise was never made.
  const missedWindow =
    `$1::timestamptz >= ${windowInstant} + interval '30 minutes'` +
    ` AND $1::timestamptz < ${windowInstant} + interval '24 hours 30 minutes'` +
    ` AND ${windowInstant} >= s.created_at`;
  const inserted = await db.query<MissedRun>(
    `INSERT INTO operator_runs (workspace_id, run_type, run_date, status)
     SELECT s.workspace_id, s.run_type, ${dayDate}, 'missed'
       FROM tenant_schedules s
      CROSS JOIN (VALUES (0), (1)) AS d(off)
      WHERE ${missedWindow}
     ON CONFLICT (workspace_id, run_type, run_date) DO NOTHING
     RETURNING workspace_id, run_type, to_char(run_date, 'YYYY-MM-DD') AS run_date`,
    [nowIso],
  );
  const flipped = await db.query<MissedRun>(
    `UPDATE operator_runs r
        SET status = 'missed', updated_at = now()
       FROM tenant_schedules s
      CROSS JOIN (VALUES (0), (1)) AS d(off)
      WHERE s.workspace_id = r.workspace_id AND s.run_type = r.run_type
        AND r.status = 'scheduled'
        AND r.run_date = ${dayDate}
        AND ${missedWindow}
      RETURNING r.workspace_id, r.run_type, to_char(r.run_date, 'YYYY-MM-DD') AS run_date`,
    [nowIso],
  );
  const interrupted = await closeInterruptedRuns(db, { nowIso });
  return [
    ...inserted,
    ...flipped,
    ...interrupted.map(
      (r): MissedRun => ({
        workspace_id: r.workspace_id,
        run_type: r.run_type,
        run_date: r.run_date,
        interrupted: true,
      }),
    ),
  ];
}
