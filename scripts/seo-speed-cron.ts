/**
 * seo-speed — the site-wide speed table's queue (SEO wave 4, unit E;
 * migration 0232).
 *
 *   npm run seo-speed
 *
 * A Railway cron (scripts/railway-fleet.mjs), every five minutes, Railway's
 * floor. Each pass works the batches owners queued with "Test the top N pages"
 * in Site audit › Speed: Google's PageSpeed test on each page, phone and
 * computer, and Chrome's real-visitor data beside it where Chrome has any.
 * Fair across workspaces, inside R3's 30 tests an hour per workspace, and
 * resumable: the rules and their tests live in apps/web/seo-speed-queue.mjs.
 * This file wires the production transport and records the pass in `job_runs`
 * every time, one with nothing to do included, so cron-health can tell "never
 * ran" from "runs and fails".
 *
 * IT SPENDS NOTHING. Google's PageSpeed and CrUX APIs are free; the key
 * (GOOGLE_PSI_API_KEY, and GOOGLE_CRUX_API_KEY when set) raises the quota.
 * Without a key the PageSpeed test still runs on Google's anonymous quota and
 * the field data is skipped, named.
 */
import { openDriver } from '../packages/db/src/driver';
import { deployedSha, recordJobRun } from '../packages/db/src/job-runs';
// @ts-expect-error — plain ESM JavaScript, no types, deliberately shared (as seo-change-alerts.ts does).
import { runSpeedPass } from '../apps/web/seo-speed-queue.mjs';

const JOB = 'seo-speed';

if (!process.env.DATABASE_URL) {
  console.error('seo-speed: DATABASE_URL is required');
  process.exit(1);
}

const env = process.env as Record<string, string | undefined>;
const sha = env.RAILWAY_GIT_COMMIT_SHA?.trim() || deployedSha();
const driver = await openDriver();
// The SEO service's pool answers `{ rows }`; the driver answers the array.
const pool = {
  query: (sql: string, params?: unknown[]) => driver.query(sql, params).then((rows) => ({ rows })),
};
type Pass = { claimed: number; measured: number; cached: number; failed: number; refused: number; retried: number; batchesClosed: number; stale: number };
let counts: Pass | null = null;
let crashed: string | null = null;

try {
  counts = await runSpeedPass({ pool, env });
} catch (error) {
  crashed = error instanceof Error ? error.message : String(error);
} finally {
  await recordJobRun(driver, {
    job: JOB,
    // A page Google could not load is a fact about that page, not the job.
    // Google refusing our key is the job's: every test would fail the same way.
    outcome: crashed || (counts?.refused ?? 0) > 0 ? 'failed' : 'ok',
    counts: counts ?? {},
    deployedSha: sha,
    detail: crashed,
  }).catch((error: unknown) => {
    console.error(`seo-speed: could not record the run marker: ${String(error).slice(0, 200)}`);
  });
  await driver.close();
}

console.log(
  crashed
    ? `seo-speed: FAILED — ${crashed.slice(0, 300)}`
    : `seo-speed: ${counts!.claimed} test(s) taken; ${counts!.measured} measured, ${counts!.cached} from the 15-minute cache, `
      + `${counts!.retried} back in the queue, ${counts!.failed} failed (${counts!.refused} refused), `
      + `${counts!.stale} stopped after three tries, ${counts!.batchesClosed} batch(es) finished`,
);
if (crashed) process.exit(1);
