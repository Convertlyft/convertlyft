/**
 * seo-wall-experiment — the free-scan wall test runs itself (SEO-1 story 35,
 * [removed when published: a note that named a real site or a private business detail]
 *
 *   npm run seo-wall-experiment                one daily pass, then the readout
 *   npm run seo-wall-experiment -- --readout   the readout only; writes nothing
 *
 * A Railway cron (scripts/railway-fleet.mjs), daily at 04:50 UTC. Each pass:
 *   1. asks the crawler which recent free scans finished → crawl_finished;
 *   2. turns free scans claimed into accounts into scan_claimed;
 *   3. steps the test (packages/db/src/seo-wall-readout.ts): switch-on at 168
 *      eligible visitors with a finished scan in 14 full days; harm stops; the
 *      day-14 sizing; the close; the one read 7 days after it;
 *   4. prints the readout — counts always, "not a result" until the read.
 * It records the pass in `job_runs` every time, so cron-health can tell "never
 * ran" from "runs and fails". Every figure it prints is a query.
 */
import { openDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { recordClaims, recordFinishedScans, type RunState } from '../packages/db/src/seo-wall-experiment';
import { readWallExperiment, stepWallExperiment, type StepResult } from '../packages/db/src/seo-wall-readout';
// @ts-expect-error — plain ESM JavaScript, no types, deliberately shared (as scan-report-email.ts does).
import { PUBLIC_SCAN_TENANT, hasSpiderCredentials, spiderStatus } from '../apps/web/seo-spider-client.mjs';

const JOB = 'seo-wall-experiment';

if (!process.env.DATABASE_URL) {
  console.error('seo-wall-experiment: DATABASE_URL is required');
  process.exit(1);
}

const env = process.env as Record<string, string | undefined>;
const driver = await openDriver();

if (process.argv.includes('--readout')) {
  try {
    console.log(JSON.stringify(await readWallExperiment(driver), null, 2));
  } finally {
    await driver.close();
  }
  process.exit(0);
}

/** The crawler's word on one run. A run it does not have (its own 404) never
 *  finishes; anything else that fails is "could not ask", tried next pass. */
async function readRun(runId: string): Promise<RunState> {
  try {
    const body = (await spiderStatus(env, { ws: PUBLIC_SCAN_TENANT, runId })) as { run?: { status?: unknown; finishedAt?: unknown } };
    const run = body?.run ?? {};
    return {
      status: typeof run.status === 'string' ? run.status : 'running',
      finishedAt: typeof run.finishedAt === 'string' ? run.finishedAt : null,
    };
  } catch (error) {
    const e = error as { status?: unknown; message?: unknown } | null;
    if (e?.status === 404 && typeof e.message === 'string' && e.message.startsWith('Run not found:')) {
      return { status: 'missing', finishedAt: null };
    }
    throw error;
  }
}

let finished: Awaited<ReturnType<typeof recordFinishedScans>> | null = null;
let claims: Awaited<ReturnType<typeof recordClaims>> | null = null;
let step: StepResult | null = null;
let crashed: string | null = null;

try {
  if (!hasSpiderCredentials(env)) throw new Error('SEO_SPIDER_BASE_URL and SEO_SPIDER_CRAWLER_TOKEN are required');
  finished = await recordFinishedScans(driver, { readRun });
  claims = await recordClaims(driver);
  step = await stepWallExperiment(driver);
  console.log(JSON.stringify(await readWallExperiment(driver), null, 2));
} catch (error) {
  crashed = error instanceof Error ? error.message : String(error);
} finally {
  await recordJobRun(driver, {
    job: JOB,
    // A scan the crawler would not answer for is retried next pass, but the
    // pass says so: cron-health reads it.
    outcome: crashed || (finished?.unread ?? 0) > 0 ? 'failed' : 'ok',
    counts: {
      ...(finished ?? {}),
      ...(claims ?? {}),
      action: step?.action ?? null,
      status: step?.status ?? null,
      stop_reason: step?.stop_reason ?? null,
      target_per_arm: step?.target_per_arm ?? null,
    },
    detail: crashed,
  }).catch((error: unknown) => {
    console.error(`seo-wall-experiment: could not record the run marker: ${String(error).slice(0, 200)}`);
  });
  await driver.close();
}

console.log(
  crashed
    ? `seo-wall-experiment: FAILED — ${crashed.slice(0, 300)}`
    : `seo-wall-experiment: ${finished!.asked} runs asked, ${finished!.finished} finished, ${finished!.unread} unread; `
      + `${claims!.claims} claims (${claims!.unattributed} without a visitor); ${step!.action} → ${step!.status}`
      + (step!.stop_reason ? ` (${step!.stop_reason})` : ''),
);
if (crashed) process.exit(1);
