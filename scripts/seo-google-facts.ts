/**
 * seo-google-facts — Google's facts about each finished crawl, delivered to the
 * SEO spider (SEO-1 story 20).
 *
 *   npm run seo-google-facts
 *
 * A Railway cron (scripts/railway-fleet.mjs), every fifteen minutes. The spider
 * holds no Google credential, so this job reads Google for it: click weights
 * from the Search Console capture (gsc_page_day), URL Inspection on a random
 * 10% slice of the crawl's own rows within Google's 2,000 calls per property
 * per day, and CrUX field Core Web Vitals at p75. The logic and its tests live
 * in apps/web/seo-google-facts.mjs and seo-google-calls.mjs; this file wires
 * the production transports and records the run in `job_runs`, so a job that
 * fails every pass alarms in cron-health.
 *
 * CrUX needs an API key on our own Google Cloud project (GOOGLE_CRUX_API_KEY);
 * without it every CrUX check abstains, named, and nothing else changes.
 */
import { openDriver } from '../packages/db/src/driver';
import { isFlagOn } from '../packages/db/src/runtime-flags';
import { deployedSha, recordJobRun } from '../packages/db/src/job-runs';
import { pipedreamEnvironment, pipedreamProxyTransport } from '../packages/operator/src/pipedream';
// The SEO service's own modules, reused rather than reimplemented: the seeds
// a crawl starts from and the facts posted after it read the same window the
// same way. Plain ESM JavaScript (apps/web runs under plain node), as
// scripts/insight-cron.ts imports its neighbours.
// @ts-expect-error — plain ESM JavaScript, no types, deliberately shared.
import { advancePosted, deliverPending } from '../apps/web/seo-google-facts.mjs';
// @ts-expect-error — same.
import { createAuditPoll } from '../apps/web/seo-audit-poll.mjs';
// @ts-expect-error — same.
import { createFlowChain } from '../apps/web/seo-flow-chain.mjs';
// @ts-expect-error — same.
import { releaseDeletedRuns } from '../apps/web/seo-audit-rows.mjs';
// @ts-expect-error — same.
import { hasSpiderCredentials, postSpiderGoogleFacts, spiderAllNativeRows, spiderGoogleFacts, spiderScore } from '../apps/web/seo-spider-client.mjs';

const JOB = 'seo-google-facts';

if (!process.env.DATABASE_URL) {
  console.error('seo-google-facts: DATABASE_URL is required');
  process.exit(1);
}

const env = process.env as Record<string, string | undefined>;
const sha = env.RAILWAY_GIT_COMMIT_SHA?.trim() || deployedSha();
const driver = await openDriver();
// The SEO service's pool answers `{ rows }`; the driver answers the array.
const pool = {
  query: (sql: string, params?: unknown[]) => driver.query(sql, params).then((rows) => ({ rows })),
  // CVL-537: a transaction (the chain's allowance lock) runs on one client, never split across the pool.
  transaction: <T,>(fn: (tx: typeof driver) => Promise<T>) => driver.transaction(fn),
};
let counts: { runs: number; delivered: number; abandoned: number; failed: number } | null = null;
let advanced: number | null = null;
let release: { released: number; failed: number; kept: number; skipped: string | null } | null = null;
let crashed: string | null = null;

try {
  if (!hasSpiderCredentials(env)) throw new Error('SEO_SPIDER_BASE_URL and SEO_SPIDER_CRAWLER_TOKEN are required');
  // Crawls nobody has opened the room for yet, moved forward with the room's
  // own poll, so a finished crawl is assessed while it is fresh.
  // QA-096: a crawl this job finishes queues its flow run, as one the 5-minute sweep finishes does
  // (10-16: 4 of 8 crawls finished here and never got a flow). Queueing spends nothing; the sweep runs it.
  // CVL-461 S16/S8: the brief maker reads seo_queue_lanes through the runtime flag reader.
  const chain = createFlowChain({ pool, env, dfsCtx: null, configured: false, isFlagOn: (_p: unknown, name: string) => isFlagOn(driver as never, name) });
  const { pollSpiderAudit } = createAuditPoll({ pool, env, bust: () => {}, onCrawlDone: (ws: string, crawlId: string) => chain.enqueue(ws, { crawlId }) });
  advanced = await advancePosted(pool, pollSpiderAudit);
  counts = await deliverPending({
    pool,
    // The environment the capture reads connections under (gsc-capture.ts), so
    // the property assessed is the one gsc_page_day holds.
    environment: pipedreamEnvironment(),
    transportFor: pipedreamProxyTransport,
    cruxKey: env.GOOGLE_CRUX_API_KEY?.trim() || null,
    fetchFn: fetch,
    spiderRows: async (ws: string, runId: string) => (await spiderAllNativeRows(env, { ws, runId })).rows,
    postFacts: (ws: string, payload: unknown) => postSpiderGoogleFacts(env, { ws, payload }),
    readFacts: (ws: string, runId: string) => spiderGoogleFacts(env, { ws, runId }),
    readScore: (ws: string, runId: string) => spiderScore(env, { ws, runId }),
    log: (line: string) => console.error(line),
  });
  // S50 — THE RELEASE PASS: the crawler holds every run a workspace started
  // (the room reads its rows there) and drops one only when told its workspace
  // is gone. Off unless SEO_SPIDER_RELEASE=1 (apps/web/seo-audit-rows.mjs says why).
  release = await releaseDeletedRuns(pool, env);
} catch (error) {
  crashed = error instanceof Error ? error.message : String(error);
} finally {
  // Written on every pass, including one with nothing to do: "ran and found
  // nothing" and "never ran" need different alarms.
  await recordJobRun(driver, {
    job: JOB,
    outcome: crashed || (counts?.failed ?? 0) > 0 || (release?.failed ?? 0) > 0 ? 'failed' : 'ok',
    counts: {
      advanced,
      runs: counts?.runs ?? null,
      delivered: counts?.delivered ?? null,
      abandoned: counts?.abandoned ?? null,
      failed: counts?.failed ?? null,
      released: release?.released ?? null,
      releaseFailed: release?.failed ?? null,
    },
    deployedSha: sha,
    detail: crashed,
  }).catch((error: unknown) => {
    console.error(`seo-google-facts: could not record the run marker: ${String(error).slice(0, 200)}`);
  });
  await driver.close();
}

console.log(
  crashed
    ? `seo-google-facts: FAILED — ${crashed.slice(0, 300)}`
    : `seo-google-facts: ${advanced} posted crawl(s) polled; ${counts!.runs} run(s), ${counts!.delivered} delivered, `
      + `${counts!.abandoned} gone from the spider, ${counts!.failed} failed`,
);
if (crashed) process.exit(1);
