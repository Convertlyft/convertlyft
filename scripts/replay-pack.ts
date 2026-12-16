/**
 * REPLAY PACK THROUGH THE DAY — CVL-499 S1b: the rec1 packer alone, a few minutes at a time.
 *
 *   npm run replay-pack          # Railway cron, hourly at :25 (scripts/railway-fleet.mjs)
 *
 * The owner allowed packing all day (2026-10-27). The night sweep (scripts/replay-sweep.ts) packs from
 * 02:05 to 03:40 UTC and then does retention; this job packs the same queue, rec1 only, with
 * recPackDayBudgetMs per run (CVL-582 S2: REC_PACK_DAY_BUDGET_MS, 15 minutes by default). A run that starts when rec-pack.ts recPackDayRunAllowed says
 * no (02:00–04:00, the night sweep; 04:40–06:30, which would reach the owner's 04:45–06:30 busy window)
 * packs nothing and says so in its marker, so the cron stays plain hourly, which the alerter has a rule
 * for (job-registry.mjs cadenceOf): at :25 that is the 02:25, 03:25, 05:25 and 06:25 runs. The schedule
 * only keeps the night and the day apart; withRecPackLock is what guarantees one packer at a time (a
 * manual or schedule-change sweep can start at any hour). A run past its budget leaves the rest for the
 * next one (rec-pack.ts: every step is safe to stop and resume).
 *
 * Its own job name, not replay-sweep's: a day of good pack markers must never hide a night whose
 * retention deletes failed (cron-health alarms on replay-sweep's marker).
 *
 * Since CVL-582 S2 a recording is packable an hour after it settles (rec-pack.ts REC_PACK_COOL_MS), so these
 * runs pack nearly every recording; the night sweep is the backstop.
 *
 * REC_PACK_DAY_OFF=1 stops it without a deploy (the run writes a marker saying so and packs nothing).
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with extensionless relative imports.
 */
import { PgNodeDriver, lockPool, openDriver, type PgDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { REC_PACK_CONCURRENCY, REC_PACK_REMOVE_BUDGET_MS, packCooledRecRecordings, recPackDayBudgetMs, recPackDayRunAllowed, withRecPackLock, type RecPackResult } from '../packages/db/src/rec-pack';
import { replayStoreFromEnv, type ReplayObjectStore } from '../packages/db/src/replay-store';

export const JOB = 'replay-pack';
/** Half the night's width in the day (Orchestrator review, 2026-10-28): fewer Storage reads and deletes in flight beside live traffic. */
export const REPLAY_PACK_DAY_CONCURRENCY = REC_PACK_CONCURRENCY / 2;
/**
 * CVL-1002 (CVA-158): the day runs' removals, objects a second, through one lane (rec-pack.ts removePerSec). On 24 Nov
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * pack and runs beside the 15 min packing budget: the run ends inside REC_PACK_REMOVE_BUDGET_MS (40 min), run-job's
 * 60 min, and well before the next :25 (Railway skips a cron start while the last run is still going). The removal
 * time is clamped as the packing budget is (recPackDayBudgetMs): a 01:25 run stops removing at 02:00, before the night
 * sweep, and a 04:25 run at 04:40, before the busy window; what is left is finished by the next run.
 */
export const REPLAY_PACK_REMOVE_PER_SEC = 30;
/** This many runs in a row (inside as many hours) finding the lock held is a stuck lock, not a busy night: the run fails so the alerter hears. */
export const REPLAY_PACK_HELD_RUNS_FAIL = 3;
const LOCK_HELD = 'another rec1 packer holds the lock: nothing packed';
/** CVL-760: a recording deferred (a storage read answered 502 or 504) this many packing runs in a row fails the run. */
export const REPLAY_PACK_DEFERRED_RUNS_FAIL = 3;

export async function runReplayPack(
  db: PgDriver,
  lockDb: PgDriver,
  store: ReplayObjectStore | null,
  opts: { env?: Record<string, string | undefined>; now?: Date; pack?: typeof packCooledRecRecordings; settleMs?: number } = {},
): Promise<RecPackResult | null> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? new Date();
  const pack = opts.pack ?? packCooledRecRecordings;
  const skip = env.REC_PACK_DAY_OFF === '1' ? 'REC_PACK_DAY_OFF=1: nothing packed'
    : !recPackDayRunAllowed(now) ? `${now.toISOString().slice(11, 16)} UTC is inside the night sweep or the busy window: nothing packed` : null;
  if (skip) {
    await recordJobRun(db, { job: JOB, outcome: 'ok', counts: { packed_rec1: null }, detail: skip });
    return null;
  }
  if (!store) {
    await recordJobRun(db, { job: JOB, outcome: 'failed', counts: { packed_rec1: null }, detail: 'no store (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY unset); nothing packed' });
    return null;
  }
  const reads = Number(env.REC_PACK_READS);
  const dayBudget = Number(env.REC_PACK_DAY_BUDGET_MS);
  let out: RecPackResult | null = null;
  let error: string | null = null;
  try {
    out = await withRecPackLock(lockDb, (signal) => pack(db, store, now, { budgetMs: recPackDayBudgetMs(now, Number.isFinite(dayBudget) && dayBudget >= 1 ? dayBudget : undefined), concurrency: REPLAY_PACK_DAY_CONCURRENCY, removePerSec: REPLAY_PACK_REMOVE_PER_SEC, removeBudgetMs: recPackDayBudgetMs(now, REC_PACK_REMOVE_BUDGET_MS), signal, ...(Number.isFinite(reads) && reads >= 1 ? { reads } : {}) }), { settleMs: opts.settleMs });
    if (out === null) {
      // The two runs before this one: all held too means the lock is stuck (a client gone mid-transaction
      // until the server's idle limit, or worse), and quietly reporting ok would let packing stop unseen.
      const before = await db.query<{ detail: string | null }>(
        `select detail from job_runs where job = $1 and ran_at > now() - make_interval(hours => $3) order by ran_at desc limit $2`,
        [JOB, REPLAY_PACK_HELD_RUNS_FAIL - 1, REPLAY_PACK_HELD_RUNS_FAIL]);
      const stuck = before.length === REPLAY_PACK_HELD_RUNS_FAIL - 1 && before.every((r) => r.detail?.startsWith(LOCK_HELD));
      await recordJobRun(db, { job: JOB, outcome: stuck ? 'failed' : 'ok', counts: { packed_rec1: null }, detail: stuck ? `${LOCK_HELD} (${REPLAY_PACK_HELD_RUNS_FAIL} runs in a row: stuck?)` : LOCK_HELD });
      return null;
    }
  } catch (e) {
    error = String(e).slice(0, 200);
  }
  // CVL-760: a recording deferred by the packing runs before this one, every one of them, is no blip: it fails the run.
  // Only runs that packed (a marker with the count) are read, so the night sweep's hours and a held lock break no streak.
  const deferredIds = (out?.deferred ?? []).slice(0, 50);
  let stuck: string[] = [];
  if (deferredIds.length > 0) {
    const before = await db.query<{ ids: unknown }>(
      `select counts->'packed_rec1_deferred' as ids from job_runs where job = $1 and counts ? 'packed_rec1_deferred' order by ran_at desc limit $2`,
      [JOB, REPLAY_PACK_DEFERRED_RUNS_FAIL - 1]);
    if (before.length === REPLAY_PACK_DEFERRED_RUNS_FAIL - 1) {
      stuck = deferredIds.filter((id) => before.every((r) => Array.isArray(r.ids) && r.ids.includes(id)));
    }
  }
  // Named in `failed` like any recording that did not pack, so the marker and the exit code (main) both say so.
  if (out) out.failed.push(...stuck.map((id) => `${id}: a storage read failed ${REPLAY_PACK_DEFERRED_RUNS_FAIL} runs in a row (502/504 or no answer)`));
  const failed = error ?? (out && out.failed.length > 0 ? `${out.failed.length} not packed — ${out.failed.slice(0, 3).join('; ')}` : null);
  await recordJobRun(db, {
    job: JOB,
    outcome: failed ? 'failed' : 'ok',
    counts: {
      packed_rec1: out?.packed ?? null,
      packed_rec1_uploads: out?.uploads ?? null,
      packed_rec1_bytes: out?.bytes ?? null,
      packed_rec1_more: out?.more ?? null,
      packed_rec1_retried: out?.retried ?? null,
      // CVL-1000: store calls that got no answer, retried in the run and (no answer again) deferred: a storm shows here.
      packed_rec1_conn_retried: out?.connectionRetried ?? null,
      packed_rec1_conn_deferred: out?.connectionDeferred ?? null,
      // CVL-1000 follow-up: reads (and lists) that got no answer and were tried once more, and the recordings they saved.
      packed_rec1_reads_retried: out?.readsRetried ?? null,
      packed_rec1_read_retry_saved: out?.readRetrySaved ?? null,
      // CVL-1002: what the paced lane removed, the recordings it left for the next run, and those it finished from their pack.
      packed_rec1_removed: out?.removed ?? null,
      packed_rec1_removals_left: out?.removalsLeft ?? null,
      packed_rec1_removals_finished: out?.removalsFinished ?? null,
      packed_rec1_stopped: out?.stopped ?? null,
      // CVL-760: the recordings left for the next run (at most 50), read back by the next run's streak check.
      packed_rec1_deferred: out ? deferredIds : null,
    },
    detail: failed,
  });
  if (error) throw new Error(`${JOB}: ${error}`);
  return out;
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const db = await openDriver();
  const lockDb = new PgNodeDriver(lockPool(url, JOB));
  try {
    const out = await runReplayPack(db, lockDb, replayStoreFromEnv(process.env));
    console.log(JSON.stringify({ job: JOB, packed_rec1: out ?? 'not packed' }));
    if (out && out.failed.length > 0) process.exitCode = 1;
  } finally {
    await lockDb.close().catch(() => {});
    await db.close();
  }
}

// THE MODULE IS THE JOB, EXCEPT UNDER THE TEST RUNNER (rank-cron.ts): vite-node
// puts no script path in process.argv, so an argv[1] check never runs the job
// (scripts/tests/cron-entry-points.test.ts).
if (!process.env.VITEST) {
  main().catch((error) => {
    console.error(`${JOB}: ${(error as Error).message}`);
    process.exit(1);
  });
}
