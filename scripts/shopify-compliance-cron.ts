/**
 * The Shopify compliance processor's cron entry (0337; owner decisions 2026-10-15) — Railway
 * service `shopify-compliance`, hourly: `npm run --silent shopify-compliance`.
 * What it does with each request: packages/db/src/shopify-compliance.ts.
 *
 * DATABASE_URL (cvl_cron) keeps the queue's books. The erase and every read of a shopper run on
 * the GDPR role's own connection (CVL_ERASER_DATABASE_URL, cvl_eraser) as the system admin
 * (GDPR_SYSTEM_ACTOR_ID), exactly like lifecycle-email's eraser. Without either, nothing is
 * processed and the run says so: Shopify allows 30 days, and a request left open is retried.
 * The run marker goes to `job_runs`, which cron-health reads.
 */
import { openDriver } from '../packages/db/src/driver';
import { openEraser } from '../packages/db/src/gdpr-eraser';
import { eraseSystems } from './erase-systems';
import { deployedSha, recordJobRun } from '../packages/db/src/job-runs';
import { processComplianceQueue, type ComplianceRun } from '../packages/db/src/shopify-compliance';
import { openRecPackLock } from '../packages/db/src/rec-pack';

const JOB = 'shopify-compliance';
const env = process.env as Record<string, string | undefined>;

if (!env.DATABASE_URL) {
  console.error(`${JOB}: DATABASE_URL is required`);
  process.exit(1);
}

const books = await openDriver();
// CVL-499 S1c: a shop erase's replay re-list runs under the rec1 packer lock (opened only if one runs).
const packer = openRecPackLock(env.DATABASE_URL, JOB);
let out: ComplianceRun | null = null;
let crashed: string | null = null;
let eraser: Awaited<ReturnType<typeof openEraser>> = null;

try {
  eraser = await openEraser(env, { open: (url) => openDriver({ url }), log: (line) => console.error(`${JOB}: ${line}`) });
  if (!eraser) throw new Error('eraser unavailable (GDPR_SYSTEM_ACTOR_ID / CVL_ERASER_DATABASE_URL); requests stay queued');
  out = await processComplianceQueue({
    books,
    eraser: eraser.db,
    actorId: eraser.actorId,
    systems: await eraseSystems(env),
    packerLock: packer.lock,
    log: (line) => console.log(`${JOB}: ${line}`),
  });
  console.log(`${JOB}: ${out.done} done, ${out.failed.length} failed, ${out.slow.length} slow, ${out.purged} export(s) purged`);
  for (const f of [...out.failed, ...out.slow]) console.error(`${JOB}: ${f}`);
} catch (error) {
  crashed = error instanceof Error ? error.message : String(error);
  console.error(`${JOB}: ${crashed}`);
} finally {
  await recordJobRun(books, {
    job: JOB,
    // CVL-839 P1b: a slow redact (its day-row steps past DAY_STEPS_ALERT_MS) alerts as a failure does.
    outcome: crashed || (out?.failed.length ?? 0) > 0 || (out?.slow.length ?? 0) > 0 ? 'failed' : 'ok',
    counts: { done: out?.done ?? 0, failed: out?.failed.length ?? 0, slow: out?.slow.length ?? 0, purged: out?.purged ?? 0 },
    deployedSha: env.RAILWAY_GIT_COMMIT_SHA?.trim() || deployedSha(),
    detail: crashed ?? (out?.failed.length || out?.slow.length ? [...out.failed, ...out.slow].slice(0, 10).join('; ') : null),
  }).catch((error: unknown) => console.error(`${JOB}: job_runs marker not written`, error));
  await packer.close();
  await eraser?.db.close();
  await books.close();
}
if (crashed || (out?.failed.length ?? 0) > 0 || (out?.slow.length ?? 0) > 0) process.exitCode = 1;
