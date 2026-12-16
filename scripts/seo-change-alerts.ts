/**
 * seo-change-alerts — each finished crawl of a site, compared with the
 * previous one (SEO-1 story 27; migration 0214).
 *
 *   npm run seo-change-alerts
 *
 * A Railway cron (scripts/railway-fleet.mjs), every fifteen minutes. Each pass
 * takes the finished full crawls nobody has compared yet, oldest first, asks
 * the crawler which findings changed against the crawl of the same site before
 * each (the diff runs there, where the rows are), and writes the alerts and the
 * crawl's answer. The rules and their tests live in apps/web/seo-change-alerts.mjs;
 * this file wires the production transports and records the run in `job_runs`
 * on every pass, one with nothing to do included, so cron-health can tell
 * "never ran" from "runs and fails".
 *
 * IT SENDS NOTHING. Alerts appear in the SEO room; the monthly client email
 * that carries them is story 32's.
 */
import { openDriver } from '../packages/db/src/driver';
import { deployedSha, recordJobRun } from '../packages/db/src/job-runs';
import { confirmFromCrawls } from '../packages/db/src/todos-confirm';
import { isFlagOn } from '../packages/db/src/runtime-flags';
// @ts-expect-error — plain ESM JavaScript, no types, deliberately shared (as seo-google-facts.ts does).
import { comparePending } from '../apps/web/seo-change-alerts.mjs';
// @ts-expect-error — same.
import { hasSpiderCredentials } from '../apps/web/seo-spider-client.mjs';

const JOB = 'seo-change-alerts';

if (!process.env.DATABASE_URL) {
  console.error('seo-change-alerts: DATABASE_URL is required');
  process.exit(1);
}

const env = process.env as Record<string, string | undefined>;
const sha = env.RAILWAY_GIT_COMMIT_SHA?.trim() || deployedSha();
const driver = await openDriver();
// The SEO service's pool answers `{ rows }`; the driver answers the array.
const pool = {
  query: (sql: string, params?: unknown[]) => driver.query(sql, params).then((rows) => ({ rows })),
};
let counts: { pending: number; compared: number; notCompared: number; noBaseline: number; failed: number } | null = null;
let crashed: string | null = null;

try {
  if (!hasSpiderCredentials(env)) throw new Error('SEO_SPIDER_BASE_URL and SEO_SPIDER_CRAWLER_TOKEN are required');
  counts = await comparePending(pool, env, { log: (line: string) => console.error(line) });
  // CVL-461 S21: a fix the compared crawl credits on every page closes its claimed to-do (S10's flag). Its own
  // failure is said and left for the next run; the compare above already wrote its answers.
  try {
    const confirmed = await confirmFromCrawls(driver, { isFlagOn: (db, name) => isFlagOn(db, name) });
    if (confirmed) console.error(`seo-change-alerts: ${confirmed} to-do(s) confirmed fixed by the crawl`);
  } catch (error) {
    console.error(`seo-change-alerts: confirming credited fixes failed: ${String(error).slice(0, 200)}`);
  }
} catch (error) {
  crashed = error instanceof Error ? error.message : String(error);
} finally {
  await recordJobRun(driver, {
    job: JOB,
    // A crawl the crawler would not answer for marks the pass: it waits, and
    // two days of that is an alarm in cron-health.
    outcome: crashed || (counts?.failed ?? 0) > 0 ? 'failed' : 'ok',
    counts: counts ?? {},
    deployedSha: sha,
    detail: crashed,
  }).catch((error: unknown) => {
    console.error(`seo-change-alerts: could not record the run marker: ${String(error).slice(0, 200)}`);
  });
  await driver.close();
}

console.log(
  crashed
    ? `seo-change-alerts: FAILED — ${crashed.slice(0, 300)}`
    : `seo-change-alerts: ${counts!.pending} crawl(s) waiting; ${counts!.compared} compared, ${counts!.notCompared} not compared, `
      + `${counts!.noBaseline} first of their site, ${counts!.failed} failed`,
);
if (crashed) process.exit(1);
