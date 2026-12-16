/**
 * token-expiry-email — token expiry is never silent (Agent Surface S4, decision
 * D22 / P7; migration 0242).
 *
 *   npm run token-expiry-email
 *
 * A Railway cron (scripts/railway-fleet.mjs), hourly. Each pass emails the
 * creator of every token that reaches 14 days or 1 day before its expiry, once
 * per token and warning, through the transactional lane
 * (packages/db/src/token-expiry.ts holds every rule and its tests). Records the
 * run in `job_runs` on every pass, one with nothing to do included, so
 * cron-health can tell "never ran" from "runs and fails".
 */
import { openDriver } from '../packages/db/src/driver';
import { deployedSha, recordJobRun } from '../packages/db/src/job-runs';
import { sendTokenExpiryWarnings, type ExpiryCounts } from '../packages/db/src/token-expiry';
import { getTransactionalEmailProvider } from '../packages/db/src/transactional-email';

const JOB = 'token-expiry-email';

if (!process.env.DATABASE_URL) {
  console.error('token-expiry-email: DATABASE_URL is required');
  process.exit(1);
}

const env = process.env as Record<string, string | undefined>;
const sha = env.RAILWAY_GIT_COMMIT_SHA?.trim() || deployedSha();
const driver = await openDriver();
let counts: ExpiryCounts | null = null;
let crashed: string | null = null;

try {
  // Without the provider key every send would "fail" and be retried forever;
  // refusing here marks the pass failed, which cron-health reads, and claims nothing.
  if (!env.RESEND_API_KEY?.trim()) throw new Error('RESEND_API_KEY is required');
  const provider = getTransactionalEmailProvider();
  counts = await sendTokenExpiryWarnings(driver, {
    send: (message) => provider.send({ ...message, log: { lane: 'token_expiry' } }),
    log: (line) => console.error(line),
  });
} catch (error) {
  crashed = error instanceof Error ? error.message : String(error);
} finally {
  await recordJobRun(driver, {
    job: JOB,
    outcome: crashed || (counts?.failed ?? 0) + (counts?.rejected ?? 0) > 0 ? 'failed' : 'ok',
    counts: { ...(counts ?? {}) },
    deployedSha: sha,
    detail: crashed,
  }).catch((error: unknown) => {
    console.error(`token-expiry-email: could not record the run marker: ${String(error).slice(0, 200)}`);
  });
  await driver.close();
}

console.log(
  crashed
    ? `token-expiry-email: FAILED — ${crashed.slice(0, 300)}`
    : `token-expiry-email: ${counts!.due} due; ${counts!.sent} sent, ${counts!.failed} failed, ${counts!.rejected} refused by the provider`,
);
if (crashed) process.exit(1);
