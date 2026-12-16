/**
 * [removed when published: a note that named a real site or a private business detail]
 *
 *   npx vite-node scripts/errors-snapshot-cron.ts
 *
 * A Railway cron (scripts/railway-fleet.mjs), every five minutes, as `cvl_cron`, beside the rollup job and apart from
 * it: its cost, its deadline and its failures are its own. apps/web/errors-snapshot.mjs holds every step and its tests;
 * it reads the rollups, issue_groups, events_v2, sessions, page_types and workspaces, and writes errors_room_snapshot
 * (0492) only. No window starts past 4.5 minutes from the run's start, so the next run is never pushed back.
 *
 * Records the run in `job_runs` under `errors-snapshot` every time, a run with nothing to build included.
 */
import { openDriver } from '../packages/db/src/driver';
import { deployedSha, recordJobRun } from '../packages/db/src/job-runs';
// @ts-expect-error — plain ESM JavaScript, no types, deliberately shared with the tests.
import { JOB_ERRORS_SNAPSHOT, snapshotRun } from '../apps/web/errors-snapshot.mjs';

if (!process.env.DATABASE_URL) {
  console.error('errors-snapshot: DATABASE_URL is required');
  process.exit(1);
}

const started = Date.now();
const sha = process.env.RAILWAY_GIT_COMMIT_SHA?.trim() || deployedSha();
const driver = await openDriver();
let failed = false;
try {
  const { outcome, counts, detail } = await snapshotRun(driver, started + 270_000);
  failed = outcome === 'failed';
  await recordJobRun(driver, { job: JOB_ERRORS_SNAPSHOT, outcome, counts, detail, deployedSha: sha });
  console.log(`errors-snapshot: ${outcome} ${JSON.stringify(counts)}${detail ? ` ${detail}` : ''}`);
} catch (error) {
  failed = true;
  const message = error instanceof Error ? error.message : String(error);
  console.error(`errors-snapshot: the run failed: ${message}`);
  await recordJobRun(driver, { job: JOB_ERRORS_SNAPSHOT, outcome: 'failed', detail: message.slice(0, 2000), deployedSha: sha }).catch(() => {});
} finally {
  await driver.close();
}
if (failed) process.exitCode = 1;
