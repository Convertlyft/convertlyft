/**
 * rollup — the daily-rollup writer (docs/design/app-audit-2026-09-30/ROLLUPS-DESIGN.md §2).
 *
 *   npm run rollup
 *
 * A Railway cron (scripts/railway-fleet.mjs), every five minutes, as `cvl_cron`. Each pass
 * folds the events and heatmap points received since each site's watermark into rollup_hour,
 * re-derives the visit days that closed or changed, and builds any site whose rule version or
 * zone moved (apps/web/rollup-writer.mjs holds every step and its tests). It writes only the
 * three rollup tables (0212), the heatmap click rollup (0288), the LCP day counts (0550, CVL-717) and job_runs, and reads events_v2,
 * sessions, heatmap_points, workspaces and visitors.created_at — what 0203 and 0288 grant the role. It also calls admin_rollup_pass() (0257),
 * the admin console's UTC hourly rollup, which the role may EXECUTE and nothing more.
 *
 * Records the run in `job_runs` on every pass, a no-op included, with the commit Railway built
 * and the watermark lag, so cron-health can tell "never ran" from "runs and falls behind" (R1).
 */
import { openDriver } from '../packages/db/src/driver';
import { deployedSha, pruneJobRuns, recordJobRun } from '../packages/db/src/job-runs';
import { pruneJobRunStarts } from '../packages/db/src/job-run-starts';
import { pruneAgentClaimChecksSafely } from '../packages/db/src/agent-claim-checks-read';
import { runApiAuditRollup } from '../packages/db/src/platform-sinks';
import { runAdminRollup } from '../packages/db/src/admin-rollup';
// @ts-expect-error — plain ESM JavaScript, no types, deliberately shared with the tests.
import { JOB_ROLLUP, rollupRunRecord, runRollup, sessionChunkDaysFrom } from '../apps/web/rollup-writer.mjs';

if (!process.env.DATABASE_URL) {
  console.error('rollup: DATABASE_URL is required');
  process.exit(1);
}

const sha = process.env.RAILWAY_GIT_COMMIT_SHA?.trim() || deployedSha();
const driver = await openDriver();
let failed = false;
try {
  // CVL-573: rebuild slices of 6 h, not a day. A day-long slice can flip FRICTION_SAMPLES to a plan that rescans the
  // [removed when published: a note that named a real site or a private business detail]
  const tally = await runRollup(driver, { chunkDays: 0.25, sessionChunkDays: sessionChunkDaysFrom(process.env) });
  const record = rollupRunRecord(tally);
  // 0258 (decision C): api_audit's daily rollup, kept forever, and the raw rows
  // past 90 days pruned — in this job, so a failure shows in job_runs like any other.
  let auditCounts = {};
  let auditFailure: string | null = null;
  try {
    const audit = await runApiAuditRollup(driver);
    auditCounts = { api_audit_days_rolled: audit.daysRolled, api_audit_rows_pruned: audit.rowsPruned };
  } catch (error) {
    auditFailure = `api_audit rollup: ${error instanceof Error ? error.message : String(error)}`;
  }
  // 0257 (admin A5): the admin console's UTC hourly rollup and lifetime counters, same job.
  let adminCounts = {};
  let adminFailure: string | null = null;
  try {
    const admin = await runAdminRollup(driver);
    adminCounts = { admin_hours_rolled: admin.hoursRolled, admin_hourly_rows: admin.rowsUpserted };
  } catch (error) {
    adminFailure = `admin hourly rollup: ${error instanceof Error ? error.message : String(error)}`;
  }
  // CVL-393: job_runs past 30 days, 02:00-03:59 UTC only (pruneJobRuns decides), same job.
  let pruneCounts = {};
  let pruneFailure: string | null = null;
  try {
    pruneCounts = { job_runs_pruned: await pruneJobRuns(driver) };
    // CVL-633: the run starts (0569) on the same 30 days and window.
    pruneCounts = { ...pruneCounts, job_run_starts_pruned: await pruneJobRunStarts(driver) };
  } catch (error) {
    pruneFailure = `job_runs prune: ${error instanceof Error ? error.message : String(error)}`;
  }
  // CVL-846 S25: agent_claim_checks past 90 days, same window; its own catch, so a failure is detail, never the outcome.
  const claimPrune = await pruneAgentClaimChecksSafely(driver);
  const outcome = auditFailure || adminFailure || pruneFailure ? 'failed' : record.outcome;
  const detail = [record.detail, auditFailure, adminFailure, pruneFailure, claimPrune.detail].filter(Boolean).join(' | ') || undefined;
  const counts = { ...record.counts, ...auditCounts, ...adminCounts, ...pruneCounts, ...claimPrune.counts };
  failed = outcome === 'failed';
  await recordJobRun(driver, { job: JOB_ROLLUP, outcome, counts, detail, deployedSha: sha });
  console.log(`rollup: ${outcome} ${JSON.stringify(counts)}`);
} catch (error) {
  failed = true;
  const message = error instanceof Error ? error.message : String(error);
  console.error(`rollup: the pass failed: ${message}`);
  await recordJobRun(driver, { job: JOB_ROLLUP, outcome: 'failed', detail: message.slice(0, 2000), deployedSha: sha }).catch(() => {});
} finally {
  await driver.close();
}
if (failed) process.exitCode = 1;
