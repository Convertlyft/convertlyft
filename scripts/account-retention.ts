/**
 * ACCOUNT RETENTION (pricing v2 V8, 0357) — Railway service `account-retention`, every 15 minutes:
 * `npm run --silent account-retention`. What it erases and why: packages/db/src/account-retention.ts.
 *
 *   - a closed account, 12 months after it was closed (decisions Q14);
 *   - an account whose owner pressed "Delete everything" in Settings, on the next pass.
 *
 * Every erase is the admin module's ONE eraser (A10 runGdpr, account scope), on its own connection
 * as cvl_eraser (CVL_ERASER_DATABASE_URL, 0308), acting as 0307's system actor
 * (GDPR_SYSTEM_ACTOR_ID) — one audited system action per account, exactly like the quiet-account
 * eraser in lifecycle-email. DATABASE_URL (cvl_cron) only reads which accounts are due, clears the
 * date of an erased one and writes the run marker. Without the eraser, due accounts are counted and
 * the run is marked failed, so the alerter says so.
 *
 *   npm run account-retention -- --dry-run   lists the due accounts; erases nothing, writes nothing.
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { deployedSha, recordJobRun } from '../packages/db/src/job-runs';
import { runAccountRetention, type RetentionCounts } from '../packages/db/src/account-retention';
import { runGdpr } from '../packages/db/src/gdpr-run';
import { openRecPackLock } from '../packages/db/src/rec-pack';
import { openEraser } from '../packages/db/src/gdpr-eraser';
import { eraseSystems } from './erase-systems';

export const JOB = 'account-retention';

export async function main(argv: readonly string[], env: Record<string, string | undefined>): Promise<number> {
  if (!env.DATABASE_URL) {
    console.error('account-retention: DATABASE_URL is required');
    return 1;
  }
  const dryRun = argv.includes('--dry-run');
  const driver = await openDriver();
  // CVL-499 S1c: an erase's replay re-list runs under the rec1 packer lock (opened only if an erase runs).
  const packer = openRecPackLock(env.DATABASE_URL, 'account-retention');
  let counts: RetentionCounts | null = null;
  let crashed: string | null = null;
  let eraser: { db: PgDriver; actorId: string } | null = null;
  try {
    if (dryRun) {
      counts = await runAccountRetention(driver, { dryRun: true, log: (line) => console.log(line) });
    } else {
      eraser = await openEraser(env, { open: (url) => openDriver({ url }), log: (line) => console.error(`account-retention: ${line}`) });
      counts = await runAccountRetention(driver, {
        eraseAccount: eraser
          ? async (accountId, reason) => {
              const result = await runGdpr(eraser!.db, {
                mode: 'apply',
                target: { account: accountId },
                actorId: eraser!.actorId,
                reason,
                systems: await eraseSystems(env),
                packerLock: packer.lock,
                log: (line) => console.error(`account-retention: gdpr ${accountId}: ${line}`),
              });
              return { ok: result.exitCode === 0, detail: `exit ${result.exitCode}${result.auditId ? `, audit ${result.auditId}` : ''}` };
            }
          : undefined,
        log: (line) => console.error(line),
      });
    }
  } catch (error) {
    crashed = error instanceof Error ? error.message : String(error);
  } finally {
    // The dry run writes nothing, its marker included.
    if (!dryRun) {
      await recordJobRun(driver, {
        job: JOB,
        outcome: crashed || (counts?.failed ?? 0) > 0 || (counts?.erase_pending ?? 0) > 0 ? 'failed' : 'ok',
        counts: { ...(counts ?? {}) },
        deployedSha: env.RAILWAY_GIT_COMMIT_SHA?.trim() || deployedSha(),
        detail: crashed ?? ((counts?.erase_pending ?? 0) > 0 ? 'accounts are due and no eraser is wired (GDPR_SYSTEM_ACTOR_ID, CVL_ERASER_DATABASE_URL)' : null),
      }).catch((error: unknown) => {
        console.error(`account-retention: could not record the run marker: ${String(error).slice(0, 200)}`);
      });
    }
    await packer.close();
    await eraser?.db.close();
    await driver.close();
  }
  console.log(
    crashed
      ? `account-retention: FAILED — ${crashed.slice(0, 300)}`
      : `account-retention: ${counts!.due} due, ${counts!.erased} erased, ${counts!.failed} failed, ${counts!.erase_pending} waiting for the eraser${dryRun ? ' (dry run)' : ''}`,
  );
  return crashed || (counts?.failed ?? 0) > 0 ? 1 : 0;
}

if (!process.env.VITEST) {
  process.exit(await main(process.argv.slice(2), process.env as Record<string, string | undefined>));
}
