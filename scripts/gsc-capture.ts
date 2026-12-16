/**
 * gsc-capture — the daily Search Console capture (metrics-layer S1, GSC part).
 *
 *   npm run gsc-capture
 *   npm run gsc-capture -- --new-only    CVL-534: only properties whose query history is missing or still being
 *                                        backfilled (scheduled 02:20 UTC, inside the backfill window, so a property
 *                                        connected since, or one a closed window left half done, gets its searches)
 *
 * A Railway cron (scripts/railway-fleet.mjs). Every connected Search Console
 * property, every search type, into `gsc_page_day`; the first run for a
 * property backfills the sixteen months Google keeps. The logic and its tests
 * live in packages/operator/src/gsc-capture.ts; this file only wires the
 * production transport and records the run.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * cron wrapper sets, so on Railway it says "unknown". Railway injects the
 * commit it built as RAILWAY_GIT_COMMIT_SHA; that is stamped first.
 */
import { openDriver } from '../packages/db/src/driver';
import { claimLease, releaseLease, renewLease } from '../packages/db/src/job-lease';
import { deployedSha, recordJobRun } from '../packages/db/src/job-runs';
import { pipedreamEnvironment, pipedreamProxyTransport } from '../packages/operator/src/pipedream';
import { StopRun, backfillWindowOpen, captureGsc, captureRunFailed, failureDetail, gscToday, type CaptureGscResult } from '../packages/operator/src/gsc-capture';

const newOnly = process.argv.includes('--new-only');
/** CVL-534: the --new-only run records as its own job (job-registry gsc-capture-new), so its ok never hides a missed
 *  05:15 run. Both share one lease: they never run at once. */
const JOB = newOnly ? 'gsc-capture-new' : 'gsc-capture';
/** S24-1: one run at a time (the 05:15 cron, the --new-only run and a run-now must not both backfill). CVL-533: a lease
 *  row (0491), never a session advisory lock on the pool (CVA-60). Short, so a killed run (OOM, SIGKILL) frees it in
 *  minutes, before run-job's 20-minute retry; renewed while the run works (at most every RENEW_EVERY_MS, before a
 *  property or a Google request), so a long property never lets a second run in. */
const LEASE_JOB = 'gsc-capture';
const LEASE_SECONDS = 600;
const RENEW_EVERY_MS = 60_000;
const holder = `${process.env.RAILWAY_DEPLOYMENT_ID ?? 'local'}:${process.pid}:${Date.now()}`;

if (!process.env.DATABASE_URL) {
  console.error('gsc-capture: DATABASE_URL is required');
  process.exit(1);
}

const sha = process.env.RAILWAY_GIT_COMMIT_SHA?.trim() || deployedSha();
const driver = await openDriver();
let result: CaptureGscResult | null = null;
let crashed: string | null = null;

// --any-hour: an explicit override of the backfill window for one run (logged on the ticket by whoever runs it).
const anyHour = process.argv.includes('--any-hour');
const backfill = backfillWindowOpen() || anyHour;
let locked = false;
let renewedAt = 0;
let spilled: string | null = null;
try {
  locked = await claimLease(driver, LEASE_JOB, holder, LEASE_SECONDS);
  renewedAt = Date.now();
  if (!locked) throw new Error('another gsc-capture run holds the lease');
  result = await captureGsc(driver, pipedreamProxyTransport, {
    environment: pipedreamEnvironment(),
    today: gscToday(),
    sha,
    queries: true, // CVL-388 S24: date × query × page into seo_gsc_query_day (the keyword list reads its 28-day view)
    backfill,
    fresh: !newOnly, // CVL-969: the daily run also reads the provisional days up to yesterday (0597)
    pauseMs: 200,
    newOnly,
    sweep: process.env.CVL_GSC_SWEEP === 'on', // CVL-839 P4: on only after 0599 is on prod and the owner's go
    heartbeat: async () => {
      if (Date.now() - renewedAt < RENEW_EVERY_MS) return;
      // A database that did not answer is not a lost lease: the lease still has its slack (LEASE_SECONDS from the
      // last renewal), so the run carries on and the next heartbeat tries again. Only a lease another run holds, or
      // no renewal inside the slack, stops it; never a property's Search Console error.
      let held: boolean;
      try { held = await renewLease(driver, LEASE_JOB, holder, LEASE_SECONDS); } catch (error) {
        if (Date.now() - renewedAt < (LEASE_SECONDS - 60) * 1000) { console.warn(`gsc-capture: lease renewal failed, retrying at the next request: ${String(error).slice(0, 160)}`); return; }
        throw new StopRun('gsc-capture could not renew its lease');
      }
      if (!held) throw new StopRun('gsc-capture lost its lease');
      renewedAt = Date.now();
    },
    // CVL-534: a --new-only run backfills inside 02–04 UTC only; the window is checked again before each property.
    mayContinue: () => !newOnly || anyHour || backfillWindowOpen(),
  });
  if (result.stoppedEarly) {
    console.log(`gsc-capture: the backfill window closed; ${result.stoppedEarly} properties left for the next run`);
    // CVL-534: one night's spill is expected for a big backfill; the third night running is not (the window is too
    // small for the backlog): that run is recorded failed, which alerts.
    const prior = await driver.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM (SELECT counts FROM job_runs WHERE job = $1 ORDER BY ran_at DESC LIMIT 2) r
        WHERE (r.counts->>'stoppedEarly')::int > 0`, [JOB]);
    if ((prior[0]?.n ?? 0) >= 2) spilled = `properties left over 3 nights running (${result.stoppedEarly} tonight)`;
  }
  if (result.deferred > 0) console.log(`gsc-capture: query backfill deferred for ${result.deferred} properties (runs 02:00–04:00 UTC)`);
} catch (error) {
  crashed = error instanceof Error ? error.message : String(error);
} finally {
  // Written on every run, including one that captured nothing and one that
  // threw: "ran and captured nothing" and "never ran" need different alarms.
  await recordJobRun(driver, {
    job: JOB,
    // CVL-1019: a property Google refuses for permission does not fail the run (so no retry, no alert), unless every
    // property tried was refused and there were at least two (captureRunFailed).
    outcome: crashed || spilled || (result ? captureRunFailed(result) : false) ? 'failed' : 'ok',
    // Nulls, never zeroes, when the run died before it could count.
    counts: {
      properties: result?.properties ?? null,
      requests: result?.requests ?? null,
      rows: result?.rows ?? null,
      failed: result?.failed ?? null,
      // CVL-1019: permission refusals, counted apart from `failed` (requests, then properties); the detail names them.
      refused: result?.refused ?? null,
      refusedProperties: result?.refusedProperties ?? null,
      deferred: result?.deferred ?? null,
      // CVL-534: properties a closed window left for the next run (the spill-over check above reads it).
      stoppedEarly: result ? (result.stoppedEarly ?? 0) : null,
      // CVL-839 P4: the sweep's deletes, only when it ran.
      ...(result?.swept ? { swept: result.swept } : {}),
    },
    deployedSha: sha,
    // CVL-1013: a failed property is named (masked) with its error kind, so the run record says which and why.
    detail: crashed ?? spilled ?? failureDetail(result?.failures ?? []),
  }).catch((error: unknown) => {
    console.error(`gsc-capture: could not record the run marker: ${String(error).slice(0, 200)}`);
  });
  if (locked) await releaseLease(driver, LEASE_JOB, holder).catch(() => {});
  await driver.close();
}

console.log(
  crashed
    ? `gsc-capture: FAILED — ${crashed.slice(0, 300)}`
    : `gsc-capture: ${result!.properties} properties, ${result!.requests} requests, ${result!.rows} rows, ${failureDetail(result!.failures) ?? `${result!.failed} failed`}`,
);
if (crashed) process.exit(1);
