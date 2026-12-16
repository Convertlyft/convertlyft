import type { PgDriver } from './connections-store.ts';
import { grantMonthlyCredits } from '../../../packages/db/src/credit-ledger.ts';
import { billingPeriod } from '../../../packages/db/src/plans.ts';
import { closeEndedTrials } from '../../../packages/db/src/plan-overrides.ts';

/**
 * THE MONTHLY REFILL — the cron `grantMonthlyCredits` was written for.
 *
 * A subscription is sold as "N credits a month". The completed Checkout grants
 * the month it lands in and nothing else; every later month needs a grant of
 * its own, whether the subscription bills monthly or yearly. This walks every
 * workspace with a plan on file and grants the CURRENT period in the
 * workspace's own timezone. Idempotent by the ledger's partial unique index
 * (one grant per workspace per period), so a cron that fires twice, or a
 * hand-run after a cron, cannot double-fund anybody.
 *
 * `skipped` counts workspaces whose period was already granted (the normal
 * answer on every day but the first of the month); `failed` counts ones that
 * threw, which are logged by the caller and retried by the next run.
 */
export interface RefillOutcome {
  readonly granted: number;
  readonly skipped: number;
  readonly failed: number;
  /** 0255: plan trials closed this run, and the unspent credits clawed back from them. */
  readonly trialsClosed: number;
  readonly trialCreditsClawedBack: number;
}

export async function refillMonthlyCredits(store: PgDriver, now: Date = new Date()): Promise<RefillOutcome> {
  // 0255 (R11 C1): FIRST close every plan trial that has ended — the row is
  // closed and the unspent part of the trial's credits is clawed back, linked
  // to its promo row ("Trial ended"). Entitlements already fell back at the
  // trial's end (the effective plan reads the clock); this is the ledger half.
  const trials = await closeEndedTrials(store, now);
  // 0245: one grant per ACCOUNT. Each account is reached through its oldest
  // site, which is all `grantMonthlyCredits` needs to resolve the pool.
  const rows = await store.query<{ id: string }>(
    `SELECT (array_agg(w.id ORDER BY w.created_at, w.id))[1]::text AS id
       FROM billing_accounts a JOIN workspaces w ON w.billing_account_id = a.id
      WHERE public.cvl_effective_plan(a.id, false) IS NOT NULL GROUP BY a.id ORDER BY 1`,
  );
  let granted = 0;
  let skipped = 0;
  let failed = 0;
  for (const { id } of rows) {
    try {
      const result = await grantMonthlyCredits(store, id, billingPeriod(now, 'UTC'));
      if (result.granted) granted += 1;
      else skipped += 1;
    } catch {
      failed += 1;
    }
  }
  return { granted, skipped, failed: failed + trials.failed, trialsClosed: trials.closed, trialCreditsClawedBack: trials.clawedBack };
}
