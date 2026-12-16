/**
 * scan-report-email — "Email me when it's ready" for the free SEO scan, sent
 * (SEO-1 story 33, the owner's criterion 4; migration 0207).
 *
 *   npm run scan-report-email
 *
 * A Railway cron (scripts/railway-fleet.mjs), every five minutes — Railway's
 * floor. Each pass asks the crawler about every scan somebody is waiting on,
 * sends the one email for each finished scan through the transactional lane,
 * and forgets each address as it is used (packages/db/src/scan-report-email.ts
 * holds every rule and its tests). Records the run in `job_runs` on every pass,
 * one with nothing to do included, so cron-health can tell "never ran" from
 * "runs and fails".
 */
import { openDriver } from '../packages/db/src/driver';
import { deployedSha, recordJobRun } from '../packages/db/src/job-runs';
import { deliverScanEmails, forgetExpiredScanEmails, scanPassOutcome, scanStateFromError, scanStateFromStatus, type DeliverCounts, type ScanState } from '../packages/db/src/scan-report-email';
import { getTransactionalEmailProvider } from '../packages/db/src/transactional-email';
// @ts-expect-error — plain ESM JavaScript, no types, deliberately shared (as seo-google-facts.ts does).
import { PUBLIC_SCAN_TENANT, hasSpiderCredentials, spiderStatus } from '../apps/web/seo-spider-client.mjs';

const JOB = 'scan-report-email';

if (!process.env.DATABASE_URL) {
  console.error('scan-report-email: DATABASE_URL is required');
  process.exit(1);
}

const env = process.env as Record<string, string | undefined>;
const sha = env.RAILWAY_GIT_COMMIT_SHA?.trim() || deployedSha();
const origin = env.CONVERTLYFT_APP_URL?.trim() || 'https://convertlyft.example';
const driver = await openDriver();
let counts: DeliverCounts | null = null;
let forgotten: { expired: number; swept: number } | null = null;
let crashed: string | null = null;

/** The crawler's answer for one scan (the mapping and its tests live in
 *  packages/db/src/scan-report-email.ts). */
async function readScan(scanId: string): Promise<ScanState> {
  try {
    return scanStateFromStatus(await spiderStatus(env, { ws: PUBLIC_SCAN_TENANT, runId: scanId }));
  } catch (error) {
    return scanStateFromError(error);
  }
}

try {
  if (!hasSpiderCredentials(env)) throw new Error('SEO_SPIDER_BASE_URL and SEO_SPIDER_CRAWLER_TOKEN are required');
  // Without the provider key every send would "fail" and wait; refusing here
  // instead marks the pass failed, which cron-health reads, and touches no row.
  if (!env.RESEND_API_KEY?.trim()) throw new Error('RESEND_API_KEY is required');
  const provider = getTransactionalEmailProvider();
  counts = await deliverScanEmails(driver, {
    readScan,
    send: (message) => provider.send({ ...message, log: { lane: 'scan_report' } }),
    origin,
    log: (line) => console.error(line),
    // CVL-567: the account links' token key, a secret this job already holds (a dedicated one would be a new Railway
    // variable). Rotating it changes only tokens not yet minted; a minted link is checked by its stored hash.
    linkKey: env.DATABASE_URL,
  });
} catch (error) {
  crashed = error instanceof Error ? error.message : String(error);
  // Retention does not wait for configuration: a pass that cannot send still
  // deletes what 0207 says it must (a no-op when deliver already did).
  forgotten = await forgetExpiredScanEmails(driver).catch(() => null);
} finally {
  await recordJobRun(driver, {
    job: JOB,
    // A crash, a send that failed or a scan the crawler would not answer for
    // marks the pass; an address the provider refused does not (CVL-988).
    outcome: scanPassOutcome(counts, crashed),
    counts: { ...(forgotten ?? {}), ...(counts ?? {}) },
    deployedSha: sha,
    detail: crashed,
  }).catch((error: unknown) => {
    console.error(`scan-report-email: could not record the run marker: ${String(error).slice(0, 200)}`);
  });
  await driver.close();
}

console.log(
  crashed
    ? `scan-report-email: FAILED — ${crashed.slice(0, 300)}`
    : `scan-report-email: ${counts!.waiting} waiting; ${counts!.sent} sent, ${counts!.failed} failed, ${counts!.rejected} refused by the provider, `
      + `${counts!.dropped} dropped (scan did not finish), ${counts!.expired} expired, ${counts!.swept} swept, ${counts!.unread} unread`,
);
if (crashed) process.exit(1);
