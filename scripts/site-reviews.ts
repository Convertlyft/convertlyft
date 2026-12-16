/**
 * CVL-519 / CVL-583 v6 — the site-reviews job (Railway, every five minutes): makes the queued site reviews, one at a
 * time per maker, within a budget that ends before the next run starts. Off unless the runtime flag
 * `site_reviews_make` is on (design-v3 G14). Every run writes its job_runs marker, a run with nothing queued included.
 *
 * DATABASE_URL is the job's own role (cvl_cron: site_reviews rows, job_runs, vendor_calls). Every read tool is called
 * the way the MCP door calls it, through REVIEW_READ_DATABASE_URL (the door's role) when it is set, and always
 * through the read-only driver (v6/read-only.ts): each statement in its own read-only transaction with its own
 * statement cap, the tools' housekeeping writes skipped, any other write refused. SUPABASE_URL +
 * SUPABASE_SERVICE_ROLE_KEY reach the private `reviews` bucket. The writer needs OPENROUTER_API_KEY; without it the
 * reviews wait in the queue. No platform cap (owner, 30 Oct): each workspace's REVIEW_CAP (8 a month) bounds its
 * reviews and MAX_CALLS each review's calls; every call's cost is recorded in vendor_calls (feature `site-review`).
 * A site with FAILED_WRITTEN_LIMIT reviews written and not sent in a UTC month waits (internal; never a customer limit),
 * and its 8th pages the ops bot (OPS_TELEGRAM_BOT_TOKEN/CHAT_ID) and the CVA relay (CVL_ALERTS_HOOK_URL/SECRET).
 */
import { ConvertlyftDb, setDbForTesting } from '../packages/db/src/db';
import { PgNodeDriver, lockPool, openDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { supabaseReplayStore } from '../packages/db/src/replay-store';
import { isFlagOn } from '../packages/db/src/runtime-flags';
import { FAILED_WRITTEN_LIMIT, REVIEWS_BUCKET, WRITTEN_AND_FAILED, failedWritten, reclaimStuck, sweepOldReviews } from '../packages/db/src/site-reviews';
import { alertHookSender } from '../packages/db/src/ops-alert-hook';
import { opsTelegramSender } from '../packages/db/src/ops-telegram';
import { queueDueReviews } from '../packages/db/src/site-review-schedule';
import { REVIEW_STATEMENT_MS } from './site-reviews/capped';
import { chromiumPrinter, type PdfPrinter } from './site-reviews/pdf';
import { REVIEW_READS_MS, makeNextV6, oneRunAtATime, siteToPage } from './site-reviews/v6/make';
import { readOnlyReads } from './site-reviews/v6/read-only';
import { WRITER_FEATURE } from './site-reviews/v6/writer';
import { narrateRun } from '../packages/operator/src/operator-narrate';
import { recordVendorCall } from '../apps/web/vendor-calls.mjs';

export const JOB_SITE_REVIEWS = 'site-reviews';
/** Stop starting new reviews after this long, so a run ends before the next one (*\/5) begins. */
const BUDGET_MS = 4 * 60_000;

const FLAG = 'site_reviews_make';

function requireEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`site-reviews: ${name} is not set`);
  return v;
}

const driver = await openDriver({ url: requireEnv('DATABASE_URL') });
const started = Date.now();
const failedSites: string[] = [];
const counts = { queuedMonthly: 0, queuedWeekly: 0, reclaimed: 0, swept: 0, ready: 0, failed: 0, retry: 0, noWriter: 0, held: 0, overlap: 0 };
// One run at a time (oneRunAtATime): the lock's own connection, as run-job.ts holds it.
const lockDb = new PgNodeDriver(lockPool(requireEnv('DATABASE_URL'), JOB_SITE_REVIEWS));
/** Reviews made at once, each its own page in the one Chromium and its own claimed row (G9: weeklies before 09:30). */
const MAKERS = 3;
// One Chromium per run, launched only when a review is made (a holder, so the finally sees what the closure set).
const browser: { printer: PdfPrinter | null } = { printer: null };
try {
  if (!(await isFlagOn(driver, FLAG))) {
    await recordJobRun(driver, { job: JOB_SITE_REVIEWS, outcome: 'ok', counts: { ...counts, off: 1 }, detail: `${FLAG} is off` });
  } else if (!(await oneRunAtATime(lockDb, async () => {
    const readUrl = process.env.REVIEW_READ_DATABASE_URL?.trim();
    // Every read tool through the read-only driver (and its per-statement cap: Railway has no query cap), for the
    // tools that read through the door's own handle as much as for the reads the job makes itself.
    const reads = readOnlyReads(readUrl ? await openDriver({ url: readUrl }) : driver, REVIEW_STATEMENT_MS).driver;
    setDbForTesting(new ConvertlyftDb(reads));
    // Slice 2 (G1): every site's due monthly and weekly review, queued once per period, before any is made.
    const queued = await queueDueReviews(driver, new Date());
    counts.queuedMonthly = queued.monthly;
    counts.queuedWeekly = queued.weekly;
    const store = supabaseReplayStore({ url: requireEnv('SUPABASE_URL'), serviceRoleKey: requireEnv('SUPABASE_SERVICE_ROLE_KEY'), bucket: REVIEWS_BUCKET });
    // S6: a run that died leaves its reviews being made; after 30 minutes they go back to the queue (or fail).
    counts.reclaimed = await reclaimStuck(driver, new Date());
    counts.swept = await sweepOldReviews(driver, store, new Date());
    // The writer, every call recorded against the review's workspace, ours to pay. Without its key nothing is made.
    const call = (workspaceId: string, attempt: () => void) => async (payload: unknown, spine: string) => (await narrateRun('site_review', payload, spine, {
      // Every vendor attempt, the model's own retries included, counts toward the review's MAX_CALLS.
      onVendorCall: (f) => { attempt(); return recordVendorCall(driver, { ...f, workspaceId, feature: WRITER_FEATURE, billedTo: 'convertlyft', actionKind: 'background' }); },
    })).reportMd;
    let launching: Promise<PdfPrinter> | null = null;
    // A launch that failed is forgotten, so the next review tries again instead of failing on the cached rejection.
    const printer = async () => browser.printer ?? (await (launching ??= chromiumPrinter().then((p) => (browser.printer = p), (error: unknown) => {
      launching = null;
      throw error;
    })));
    const maker = async () => {
      while (Date.now() - started < BUDGET_MS) {
        const made = await makeNextV6({ driver, reads, store, call, printer, readsMs: REVIEW_READS_MS });
        if (made.outcome === 'none') return;
        counts[made.outcome] += 1;
        const ours = siteToPage(made); // [removed when published: a note that named a real site or a private business detail]
        if (ours && !failedSites.includes(ours)) failedSites.push(ours);
        // THE HOLD (internal): a site's 8th written-and-failed review this month pages us once; its queue waits.
        if (made.outcome === 'failed' && WRITTEN_AND_FAILED.includes(made.reason) && made.workspaceId
          && (await failedWritten(driver, made.workspaceId, new Date())) === FAILED_WRITTEN_LIMIT) {
          counts.held += 1;
          await alertHookSender(opsTelegramSender()).send(
            `Site reviews: workspace ${made.workspaceId} reached ${FAILED_WRITTEN_LIMIT} reviews written and not sent this month (UTC); its queued reviews wait until the month turns.`,
            { rule: 'site_review_failed_written', kind: 'event', dedupKey: null, group: `site_review_failed_written:${made.workspaceId}`, incidentId: null, at: new Date().toISOString() },
          ).catch((error: unknown) => console.error('[site-reviews] hold alert not sent:', (error as Error)?.message ?? error));
        }
      }
    };
    if (process.env.OPENROUTER_API_KEY?.trim()) await Promise.all(Array.from({ length: MAKERS }, maker));
    else counts.noWriter = 1;
    await recordJobRun(driver, { job: JOB_SITE_REVIEWS, outcome: 'ok', counts: { ...counts, failed_sites: failedSites } });
  }))) {
    counts.overlap = 1;
    await recordJobRun(driver, { job: JOB_SITE_REVIEWS, outcome: 'ok', counts, detail: 'the previous run is still making reviews' });
  }
} catch (error) {
  await recordJobRun(driver, { job: JOB_SITE_REVIEWS, outcome: 'failed', counts, detail: (error as Error)?.message ?? String(error) });
  process.exitCode = 1;
} finally {
  await browser.printer?.close().catch(() => {});
  await lockDb.close().catch(() => {});
  await driver.close();
}
