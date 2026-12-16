/**
 * The lifecycle sweep's cron entry (2026-10-11) — Railway service
 * `lifecycle-email`, every five minutes: `npm run --silent lifecycle-email`.
 * What it sends and why it never sends twice: `lifecycle-email-sweep.ts`.
 *
 * DATABASE_URL, RESEND_API_KEY and CONVERTLYFT_SESSION_SECRET are all required.
 * GDPR_SYSTEM_ACTOR_ID and CVL_ERASER_DATABASE_URL turn on the quiet-account
 * eraser (and with it the quiet notice); either missing, both stay off.
 * Without the secret every unsubscribe link would be signed with a random
 * per-process key and verify nowhere, so the pass refuses rather than mail a
 * dead link. The run marker goes to `job_runs`, which cron-health reads.
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { deployedSha, recordJobRun } from '../packages/db/src/job-runs';
import { getEmailProvider } from '../packages/db/src/digest-email-provider';
import { getTransactionalEmailProvider } from '../packages/db/src/transactional-email';
import { runLifecycleSweep, type SweepCounts } from '../packages/db/src/lifecycle-email-sweep';
import { runGdpr } from '../packages/db/src/gdpr-run';
import { openRecPackLock } from '../packages/db/src/rec-pack';
import { openEraser } from '../packages/db/src/gdpr-eraser';
import { eraseSystems } from './erase-systems';
import { captureSignal } from '../packages/db/src/server-errors';

const JOB = 'lifecycle-email';
const env = process.env as Record<string, string | undefined>;

if (!env.DATABASE_URL) {
  console.error('lifecycle-email: DATABASE_URL is required');
  process.exit(1);
}

const driver = await openDriver();
// CVL-499 S1c: an erase's one cleanup try re-lists replays under the rec1 packer lock (opened only if an erase runs).
const packer = openRecPackLock(env.DATABASE_URL, 'lifecycle-email');
let counts: SweepCounts | null = null;
let crashed: string | null = null;
let eraser: { db: PgDriver; actorId: string } | null = null;
/** CVL-388: why the quiet-account eraser is off this run, if it is (0397 left it off for 1.5 h behind an 'ok'). */
// `as`, not a type annotation: it is set in openEraser's callback, which TypeScript's narrowing does not follow.
let eraserOff = null as string | null;

try {
  if (!env.RESEND_API_KEY?.trim()) throw new Error('RESEND_API_KEY is required');
  if (!env.CONVERTLYFT_SESSION_SECRET?.trim()) throw new Error('CONVERTLYFT_SESSION_SECRET is required to sign unsubscribe links');
  const notices = getEmailProvider();
  const transactional = getTransactionalEmailProvider();
  // 0269 / A10: quiet Free accounts past their date are erased through the admin
  // module's ONE eraser, as the system actor: 0307's dedicated system admin
  // (system@convertlyft.example, cannot sign in), whose fixed id the service carries
  // in GDPR_SYSTEM_ACTOR_ID (packages/db/src/gdpr.ts GDPR_SYSTEM_ACTOR_ID).
  // 0308 (owner Q33 = A): the erase runs on its OWN connection, as `cvl_eraser`
  // (CVL_ERASER_DATABASE_URL); this service's DATABASE_URL role (cvl_cron) cannot.
  // Without the id, without the URL, or on a connection that cannot run the whole
  // erase, nothing is erased and no notice is sent — the sweep counts the accounts
  // and says so (erase_pending, withheld).
  eraser = await openEraser(env, { open: (url) => openDriver({ url }), log: (line) => console.error(line), onOff: (why) => { eraserOff = why; } });
  counts = await runLifecycleSweep(driver, {
    origin: env.CONVERTLYFT_APP_URL?.trim() || 'https://convertlyft.example',
    // Keeps the sender's site, person and category (Ready for you), so Admin's per-kind email health sees them.
    sendNotice: (m) => notices.send({ ...m, log: { lane: 'lifecycle', ...m.log } }),
    // A price notice names its own lane (price_notice); every other mail here is 'lifecycle'.
    sendTransactional: (m) => transactional.send({ ...m, log: { lane: 'lifecycle', ...m.log } }),
    eraseAccount: eraser
      ? async (accountId, reason) => {
          const result = await runGdpr(eraser!.db, {
            mode: 'apply',
            target: { account: accountId },
            actorId: eraser!.actorId,
            reason,
            systems: await eraseSystems(env),
            packerLock: packer.lock,
            log: (line) => console.error(`lifecycle-email: gdpr ${accountId}: ${line}`),
          });
          return { ok: result.exitCode === 0, detail: `exit ${result.exitCode}${result.auditId ? `, audit ${result.auditId}` : ''}` };
        }
      : undefined,
    log: (line) => console.error(line),
  });
} catch (error) {
  crashed = error instanceof Error ? error.message : String(error);
} finally {
  await recordJobRun(driver, {
    job: JOB,
    outcome: crashed || (counts?.failed ?? 0) > 0 ? 'failed' : 'ok',
    counts: { ...(counts ?? {}), eraser_off: eraserOff ? 1 : 0 },
    deployedSha: env.RAILWAY_GIT_COMMIT_SHA?.trim() || deployedSha(),
    // The run still sent what it could; the marker names the off eraser so a reader of job_runs sees it.
    detail: crashed ?? (eraserOff ? `quiet-account eraser OFF: ${eraserOff}`.slice(0, 500) : null),
  }).catch((error: unknown) => {
    console.error(`lifecycle-email: could not record the run marker: ${String(error).slice(0, 200)}`);
  });
  // Paged, not only logged: an error-level signal is a new fingerprint the ops alerter sends (new_error_fingerprint).
  // RUNBOOK: it pages the FIRST time only (same fingerprint after). A later outage shows in every run's job_runs
  // detail ("quiet-account eraser OFF: …") and counts.eraser_off = 1; check those, then the eraser's missing grants
  // with `npx vite-node scripts/eraser-surface-check.ts` (SUPABASE_ACCESS_TOKEN set).
  if (eraserOff) await captureSignal(`job:${JOB}`, 'eraser.off', { reason: eraserOff.slice(0, 200) }).catch(() => null);
  await packer.close();
  await eraser?.db.close();
  await driver.close();
}

console.log(
  crashed
    ? `lifecycle-email: FAILED — ${crashed.slice(0, 300)}`
    : `lifecycle-email: ${counts!.sent} sent, ${counts!.failed} failed, ${counts!.skipped} already sent or nothing to name`,
);
if (crashed) process.exit(1);
