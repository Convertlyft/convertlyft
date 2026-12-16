/**
 * [removed when published: a note that named a real site or a private business detail]
 *
 * Once a day it deletes every replay chunk and recording past the retention
 * window, so that "recordings are kept for 30 days" is a fact about the
 * database and not only a sentence on a page.
 *
 * [removed when published: a note that named a real site or a private business detail]
 *     npm run --silent sweep >> /var/log/cvl-sweep.log 2>&1
 *
 * WHY THIS FILE EXISTS AT ALL. `sweepExpiredReplays` has been written, tested
 * and correct since S9b, and had ZERO production callers: no route, no cron, no
 * script. What shipped instead was a READ FILTER — the playback route hides
 * anything past the window — so the bytes stayed in Postgres indefinitely while
 * four strings in the replays UI told the customer they had been deleted. A
 * retention promise a reader cannot verify is not a retention policy; it is a
 * claim. This is the caller that makes it true.
 *
 * It runs at 02:05 (CVL-499: was 03:45, after the heatmap capture, when both shared one
 * single-CPU box; each Railway job now has its own container). The rec1 pack runs until
 * 03:40 (no new recording starts after it), then the retention deletes, which have no time
 * limit of their own: expected end about 03:55, inside the
 * owner's 02–04 UTC window;
 * how long that tail really takes is read off job_runs (duration_ms) after the first nights.
 *
 * CVL-239 ADDED A SECOND DELETION HERE RATHER THAN A SECOND CRON. Expired
 * `device_codes` rows had no remover anywhere in the repository — expiry was
 * checked at read time, so an expired row was inert but permanent, and RFC 8628
 * step 1 is unauthenticated by design. This is the nightly sweep the box
 * already runs, and the run marker it already writes is the one
 * `cron-health.yml`'s sweep-liveness query already alarms on — it names exactly
 * `replay-sweep` and `heatmap-sweep`. A third job name would have needed a new
 * [removed when published: a note that named a real site or a private business detail]
 * observe a deletion that this process is already awake for. The job name
 * therefore stays `replay-sweep`; what it removed is in `counts`.
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with
 * extensionless relative imports, which Node's ESM resolver cannot follow. The
 * cron calls the package script, and `vite-node` is a pinned entry in
 * `dependencies` for the reason digest-cron.ts documents — as a devDependency
 * it would be deleted by `npm ci --omit=dev` and the failure would be silent,
 * which for THIS job means data the customer believes is gone quietly staying.
 *
 * DATABASE_URL is REQUIRED and deliberately unguessed: `openDriver` silently
 * falls back to a local pglite directory without it, which on a server means a
 * sweep that reports success every night against a database nobody reads —
 * exactly the failure mode this ticket exists to close, wearing a new hat.
 *
 * Arguments:
 *   --dry-run   report how many rows WOULD be deleted and exit without deleting
 *               anything. This is how you verify a fresh install, and how you
 *               check the window without committing to the consequence.
 */
import { PgNodeDriver, lockPool, openDriver } from '../packages/db/src/driver';
import { countExpiredDeviceCodes, sweepExpiredDeviceCodes } from '../packages/db/src/device-codes';
import { countOldHeatmapPoints, sweepOldHeatmapPoints } from '../packages/db/src/heatmap-points';
import { verifyAllLedgers, type LedgerAudit } from '../packages/db/src/fix-ledger';
import { confirmSnippetInstalls, type SnippetConfirmation } from '../packages/db/src/connections';
import { JOB_REPLAY_SWEEP, recordJobRun } from '../packages/db/src/job-runs';
import { REPLAY_RETENTION_DAYS, retentionCutoff } from '../packages/db/src/replay';
import { countExpiredReplays, sweepExpiredReplays } from '../packages/db/src/replay-sweep';
import { countCooledRecRecordings, packCooledRecRecordings, recPackBudgetMs, withRecPackLock, type RecPackResult } from '../packages/db/src/rec-pack';
import { sweepRecBlobs } from '../packages/db/src/rec-blobs';
import { replayStoreFromEnv } from '../packages/db/src/replay-store';

const dryRun = process.argv.slice(2).includes('--dry-run');

if (!process.env.DATABASE_URL) {
  console.error('replay-sweep: DATABASE_URL is required');
  process.exit(1);
}

const at = new Date();
const cutoff = retentionCutoff(at);
const driver = await openDriver();
// 0269: the Storage bucket cooled recordings are packed into, from the job's own
// environment (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY, CORE_VARS on Railway).
// Null is reported, never guessed: without it nothing is packed and a packed
// recording past retention keeps its row (replay.ts says why).
const store = replayStoreFromEnv(process.env);

try {
  if (dryRun) {
    // Counted by the module that owns the deletion, from the same cutoff — NOT
    // by a second copy of the predicates living here. A dry run whose WHERE
    // clauses can drift from the real ones reports a number the real run will
    // not produce, and nothing imports this file, so nothing would catch it.
    // Still a separate function rather than a flag on the sweep: one function
    // that sometimes deletes and sometimes does not is how a dry run eventually
    // deletes something.
    const would = await countExpiredReplays(driver, at);
    const wouldDeviceCodes = await countExpiredDeviceCodes(driver, at);
    const wouldHeatmap = await countOldHeatmapPoints(driver, at);
    const wouldPackRec = await countCooledRecRecordings(driver, at);
    console.log(
      JSON.stringify({
        dry_run: true,
        at: at.toISOString(),
        retention_days: REPLAY_RETENTION_DAYS,
        cutoff,
        store: store ? 'replays bucket' : 'none (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY unset)',
        would_pack_rec1: wouldPackRec,
        would_delete: { ...would, device_codes: wouldDeviceCodes, heatmap_points: wouldHeatmap },
      }),
    );
  } else {
    let packedRec: RecPackResult | null = null;
    // CVL-582 S18 part 3: brotli packs converted to gzip in what is left of the night's rec1 budget.
    let repackedBr: RecPackResult | null = null;
    // CVL-499 S1b: true when another packer held the rec1 lock, so this run packed no rec1 (a failure: see below).
    let recLockHeld: boolean | null = null;
    let swept: Awaited<ReturnType<typeof sweepExpiredReplays>> | null = null;
    let blobs: number | null = null;
    let deviceCodes: number | null = null;
    let heatmapPoints: number | null = null;
    let ledger: LedgerAudit | null = null;
    let installs: SnippetConfirmation | null = null;
    const failed: string[] = [];
    // 0269 — PACK BEFORE SWEEPING. Cooled recordings go to Storage first, so a
    // recording that reaches retention tonight is deleted as an object with its
    // row rather than as rows the pack never saw. A recording that will not
    // pack stays in Postgres and is named; the run is marked failed so
    // cron-health sees a backlog forming before the 92-day alarm does.
    if (store) {
      // CVL-384 S2b: rec1 recordings, one file per upload, folded into one pack each, with its own budget
      // (CVL-499 S1: to 03:40 UTC). CVL-582 S11: the legacy cvl pass is gone with the cvl lane; a cvl recording
      // left unpacked plays from replay_chunks and is deleted on the same retention clock.
      try {
        // CVL-442 S1: REC_PACK_READS=1 puts chunk reads back to one at a time without a deploy.
        const reads = Number(process.env.REC_PACK_READS);
        // CVL-499 S1: REC_PACK_NIGHT_BUDGET_MS=300000 puts the night back to 5 minutes without a deploy.
        const nightCap = Number(process.env.REC_PACK_NIGHT_BUDGET_MS);
        const budgetMs = recPackBudgetMs(new Date(), Number.isFinite(nightCap) && nightCap >= 1 ? nightCap : undefined);
        // CVL-499 S1b: under the lock the hourly replay-pack also takes, so two packers never share the queue;
        // on a connection of its own (driver.ts lockPool), held for the whole pack, closed straight after.
        const lockDb = new PgNodeDriver(lockPool(process.env.DATABASE_URL!, 'replay-sweep'));
        const packStarted = Date.now();
        try {
          packedRec = await withRecPackLock(lockDb, (signal) => packCooledRecRecordings(driver, store, at, { budgetMs, signal, ...(Number.isFinite(reads) && reads >= 1 ? { reads } : {}) }));
        } finally {
          await lockDb.close().catch(() => {});
        }
        recLockHeld = packedRec === null;
        // Nothing else packs at 02:05 (replay-pack stays out of 02:00–04:00), so a held lock here is a stuck one.
        if (recLockHeld) failed.push('packCooledRecRecordings: another rec1 packer holds the lock; rec1 not packed this run');
        else if (packedRec && packedRec.failed.length > 0) failed.push(`packCooledRecRecordings: ${packedRec.failed.length} not packed — ${packedRec.failed.slice(0, 3).join('; ')}`);
        // CVL-582 S18 part 3 (owner 1a): what is left of the budget converts the brotli packs written before packs became
        // gzip, oldest first, over a few nights. REC_PACK_BR_BEFORE is the later of the Railway replay-pack and
        // replay-sweep redeploys on #1831's sha (not the Vercel deploy: an hourly run on the old image still writes brotli);
        // unset: nothing; unset it once a night checks none. Under the same lock key, run again (the cooled pass released it).
        const brBefore = Date.parse(process.env.REC_PACK_BR_BEFORE ?? '');
        const left = budgetMs - (Date.now() - packStarted);
        // Review #1838: a cutoff after this run's start (a typo, a future date, a zone) would be "everything, every night".
        if (Number.isFinite(brBefore) && brBefore > at.getTime()) failed.push(`repack brotli: REC_PACK_BR_BEFORE (${process.env.REC_PACK_BR_BEFORE}) is after this run's start; skipped`);
        else if (!recLockHeld && !(packedRec?.more) && Number.isFinite(brBefore) && left > 0) {
          const brLockDb = new PgNodeDriver(lockPool(process.env.DATABASE_URL!, 'replay-sweep'));
          try {
            repackedBr = await withRecPackLock(brLockDb, (signal) => packCooledRecRecordings(driver, store, at, {
              budgetMs: left, signal, brotliBefore: new Date(brBefore).toISOString(), rescrub: process.env.REC_PACK_RESCRUB === '1', ...(Number.isFinite(reads) && reads >= 1 ? { reads } : {}) }));
          } finally {
            await brLockDb.close().catch(() => {});
          }
          if (repackedBr && repackedBr.failed.length > 0) failed.push(`repack brotli: ${repackedBr.failed.length} not converted — ${repackedBr.failed.slice(0, 3).join('; ')}`);
        }
      } catch (error) {
        failed.push(`packCooledRecRecordings: ${String(error).slice(0, 200)}`);
      }
    } else {
      failed.push('packCooledRecRecordings: no store (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY unset); nothing packed');
    }
    try {
      // A try EACH, not one around both. They delete from unrelated tables and
      // neither depends on the other's result, so sharing a try would couple
      // them: a recurring replay failure would silently skip the device-code
      // deletion entirely, which is the unbounded-growth condition CVL-239
      // exists to end, reintroduced through the back door. Both are attempted
      // on every run; the throw is re-raised after the marker so the process
      // still exits non-zero and the log still carries the stack.
      try {
        swept = await sweepExpiredReplays(driver, at, store);
        if (swept.failed.length > 0) failed.push(`sweepExpiredReplays: ${swept.failed.length} object(s) not removed — ${swept.failed.slice(0, 3).join('; ')}`);
      } catch (error) {
        failed.push(`sweepExpiredReplays: ${String(error).slice(0, 200)}`);
      }
      // CVL-384 S3: stylesheets no recording inside retention can name (object, then row).
      if (store) {
        try {
          blobs = await sweepRecBlobs(driver, store, at);
        } catch (error) {
          failed.push(`sweepRecBlobs: ${String(error).slice(0, 200)}`);
        }
      }
      try {
        deviceCodes = await sweepExpiredDeviceCodes(driver, at);
      } catch (error) {
        failed.push(`sweepExpiredDeviceCodes: ${String(error).slice(0, 200)}`);
      }
      // F10 (SPEED-SCALE-BUILD, 0290): heatmap movement points past 90 days, in batches. Its own
      // try for the reason above: an unrelated table, never skipped by another deletion's failure.
      try {
        heatmapPoints = await sweepOldHeatmapPoints(driver, at);
      } catch (error) {
        failed.push(`sweepOldHeatmapPoints: ${String(error).slice(0, 200)}`);
      }
      // CVL-246 — THE ONLY THING HERE THAT DELETES NOTHING, and the third job
      // in this process for the reason CVL-239 was the second: `verifyLedger`
      // has been correct and callerless since CVL-119, and a hash chain nobody
      // walks is a log with extra steps. This is the nightly process the box
      // already runs, so it needs no crontab line and no workflow edit.
      //
      // A BROKEN CHAIN MARKS THE RUN FAILED. That deliberately shares
      // `outcome` with the two deletions — `cron-health` alarms on `outcome`
      // since CVL-241, and a second alarm for one condition trains people to
      // ignore the file. `detail` says which of the three it was, and `counts`
      // carries the numbers, so an operator can tell them apart without ssh.
      try {
        ledger = await verifyAllLedgers(driver);
        if (ledger.broken.length > 0) {
          const first = ledger.broken[0]!;
          failed.push(
            `fix_ledger: ${ledger.broken.length} workspace(s) with a broken chain` +
              ` — first ${first.workspaceId} at seq ${first.breakAt}`,
          );
        }
      } catch (error) {
        failed.push(`verifyAllLedgers: ${String(error).slice(0, 200)}`);
      }
      // CVL-251 — close every snippet install whose workspace has sent an
      // event since its pull request was opened. Fourth job in this process,
      // for the reason CVL-239 was the second and CVL-246 the third: this is
      // the nightly runtime the box already runs and cron-health already
      // alarms on, so it needs no crontab line and no edit to a workflow this
      // lane does not own.
      //
      // IT NEVER PUSHES ONTO `failed` WHEN IT FINDS WORK OUTSTANDING, which is
      // the one thing it does differently from the three above. An owner who
      // has not merged yet is the NORMAL case on the day of a push; an alarm
      // that fires the night somebody is still thinking about it is an alarm
      // people learn to ignore, and this file already carries two conditions
      // that deserve one. `counts` carries both numbers, and "waiting too
      // long" is a question answered by reading them over time.
      try {
        installs = await confirmSnippetInstalls(driver, at);
      } catch (error) {
        failed.push(`confirmSnippetInstalls: ${String(error).slice(0, 200)}`);
      }
    } finally {
      // CVL-211. Written on EVERY run, including one that deleted nothing and
      // one that threw. The log line below already says "0 deleted" for a human
      // reading it at 4am — but nothing outside that box can see the log, so
      // the alarm had no way to tell a quiet sweep from a sweep that was never
      // installed. This row is the difference, and recording it in a `finally`
      // is deliberate: a run that failed is still a run, and "ran and failed"
      // needs a different alarm from "never ran".
      await recordJobRun(driver, {
        job: JOB_REPLAY_SWEEP,
        outcome: failed.length === 0 ? 'ok' : 'failed',
        // Nulls, never zeroes, for a deletion that did not run. Zero is a real
        // answer meaning "nothing was expired"; a failed run reporting zero is
        // the same lie this marker exists to stop. ONE marker covers two
        // deletions because one PROCESS ran — but `outcome` is then shared, so
        // an operator reading `failed` must be able to see which half it was
        // without ssh: `counts` says which one produced no number, and `detail`
        // names it outright.
        counts: {
          recordings: swept?.recordings ?? null,
          chunks: swept?.chunks ?? null,
          objects: swept?.objects ?? null,
          stylesheets: blobs,
          // What the rec1 pack moved to Storage tonight; nulls when it did not run.
          packed_rec1: packedRec?.packed ?? null,
          packed_rec1_uploads: packedRec?.uploads ?? null,
          packed_rec1_bytes: packedRec?.bytes ?? null,
          packed_rec1_more: packedRec?.more ?? null,
          packed_rec1_retried: packedRec?.retried ?? null,
          packed_rec1_stopped: packedRec?.stopped ?? null,
          // CVL-760 review LOW 3: recordings left for the next run after a storage read answered 502/504 (at most 50 named).
          packed_rec1_deferred: packedRec ? packedRec.deferred.slice(0, 50) : null,
          packed_rec1_lock_held: recLockHeld,
          // Recordings the brotli pass went through (converted or already gzip), the gzip bytes it wrote, and whether more wait.
          repack_br_checked: repackedBr?.packed ?? null,
          repack_br_oversize: repackedBr?.oversize ?? null,
          repack_br_deferred: repackedBr ? repackedBr.deferred.slice(0, 50) : null,
          repack_br_bytes: repackedBr?.bytes ?? null,
          repack_br_more: repackedBr?.more ?? null,
          // CVL-753: recordings the night re-scrubbed with today's rules and rewrote.
          repack_br_rescrubbed: repackedBr?.rescrubbed ?? null,
          repack_br_rescrub_oversize: repackedBr?.rescrubOversize ?? null,
          // CVL-753 (#2176 review): which re-scrubbed recordings still hold what the old rules kept (over the cap, or
          // both writes refused as too big), by session id: the list to finish by hand or by a later pass.
          repack_br_rescrub_kept: repackedBr ? repackedBr.rescrubKept : null,
          device_codes: deviceCodes,
          heatmap_points: heatmapPoints,
          // Nulls when the audit itself threw, for the same reason the
          // deletions use them: zero is a real answer meaning "no broken
          // chains", and a run that never looked must not report it.
          ledger_workspaces: ledger?.workspaces ?? null,
          ledger_entries: ledger?.entries ?? null,
          ledger_broken: ledger?.broken.length ?? null,
          installs_confirmed: installs?.confirmed ?? null,
          installs_waiting: installs?.waiting ?? null,
        },
        detail: failed.length === 0 ? null : failed.join(' | '),
      }).catch((error: unknown) => {
        // The marker must never be the thing that fails the sweep. A deletion
        // that happened and went unrecorded is a worse outcome than a noisy
        // log, but it is a far better one than a deletion that did not happen.
        console.error(`replay-sweep: could not record the run marker: ${String(error).slice(0, 200)}`);
      });
    }
    // A quiet run prints zeroes rather than nothing: "0 deleted" and "the job
    // never ran" have to be distinguishable in a log a human reads at 4am.
    console.log(
      JSON.stringify({
        at: at.toISOString(),
        retention_days: REPLAY_RETENTION_DAYS,
        cutoff,
        packed_rec1: packedRec ?? 'not packed',
        deleted: { ...(swept ?? {}), stylesheets: blobs, device_codes: deviceCodes, heatmap_points: heatmapPoints },
        installs: installs ?? 'not checked',
        ledger: ledger ?? 'not verified',
      }),
    );
    // Re-raised only now, after both deletions were attempted and the marker
    // was written. A cron whose failing job exits 0 is a job nobody is told
    // about — the exit code is what the log wrapper and any future alarm read.
    if (failed.length > 0) throw new Error(`replay-sweep: ${failed.join(' | ')}`);
  }
} finally {
  await driver.close();
}
