/**
 * The Errors room's weekly escalation forecast (docs/design/errors-room-2026-09-25.md §7.2, Task 9) —
 * Sentry's weekly forecast task (`issues/escalating/forecasts.py`), as a command.
 *
 *   npm run errors-forecast
 *
 * Railway runs it Monday 07:15 UTC (`scripts/railway-fleet.mjs`, `errors-forecast`).
 *
 * For every workspace with an error group, each open issue's 14 daily ceilings are computed from its
 * last 7 days of events and stored in `issue_groups.forecast` (`forecastErrors`). The 5-minute watch
 * sweep reads them to decide when an issue is escalating, and computes one on the spot for an issue
 * that has none yet, or whose forecast is past Sentry's 14-day TTL — so a missed week makes the
 * ceiling less seasonal, never absent.
 *
 * IT SPENDS NOTHING: the database, no vendor, no model. One workspace's failure is not every
 * workspace's; the run is recorded in `job_runs` either way, the way every scheduled job records
 * itself (packages/db/src/job-runs.ts), and a failure exits non-zero.
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with extensionless relative imports.
 */
import { openDriver } from '../packages/db/src/driver';
import { forecastErrors } from '../packages/db/src/error-lifecycle-store';
import { recordJobRun } from '../packages/db/src/job-runs';

const JOB_ERRORS_FORECAST = 'errors-forecast';

async function main(): Promise<void> {
  const db = await openDriver();
  let failed: string | null = null;
  const totals = { workspaces: 0, issues: 0 };
  try {
    const workspaces = await db.query<{ id: string }>(
      `SELECT w.id FROM workspaces w
        WHERE EXISTS (SELECT 1 FROM issue_groups g WHERE g.workspace_id = w.id)
        ORDER BY w.id`,
    );
    const now = new Date();
    for (const w of workspaces) {
      try {
        totals.issues += await forecastErrors(db, w.id, now);
        totals.workspaces += 1;
      } catch (err) {
        failed = `${w.id}: ${(err as Error).message}`;
        console.error(`errors-forecast: ${w.id} failed:`, (err as Error).message);
      }
    }
    console.log(`errors-forecast: ${totals.issues} issues forecast across ${totals.workspaces} workspaces`);
    await recordJobRun(db, { job: JOB_ERRORS_FORECAST, outcome: failed ? 'failed' : 'ok', counts: totals, detail: failed });
  } finally {
    await db.close();
  }
  if (failed) process.exitCode = 1;
}

// Same entry shape as `insight-cron.ts`: under vite-node there is no honest "am I the entry point"
// test — the module IS the job.
main().catch((err) => {
  console.error(`errors-forecast: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
