import type { PgDriver } from './connections-store.ts';
import type { StripeEnv } from './stripe-env.ts';
import { cancelSubscriptionNow, subscriptionStatus } from './stripe-subscription.ts';
import { PAYMENT_GRACE_DAYS } from '../../../packages/db/src/billing-policy.ts';
import { PAID_PLANS_OPEN } from '../../../packages/db/src/paid-plans.ts';
import { pricingV2On } from '../../../packages/db/src/pricing-v2.ts';
import { enterChange, IN_FLIGHT_MINUTES, leaveChange } from './plan-change-marker.ts';

/**
 * CVL-400 row 11: the stale-marker pass gets its own share of the run, checked before each account.
 * One account's settle is at most ~4 Stripe calls of 10 s each, so the worst case past the budget
 * is ~40 s — inside the function's limit with dunning already done.
 */
const MARKER_BUDGET_MS = 20_000;
import { runAutoScale, type AutoScaleOutcome } from './billing-auto-scale.ts';

/**
 * THE BILLING SWEEP (pricing spec step 5) — the two things that move money or
 * end a plan WITHOUT a press. Every five minutes, from a Vercel cron through
 * `GET /connect/billing/sweep` (`stripe-routes.ts`, the refill's door), in the
 * service that already holds the Stripe key and writes the ledger — not on a
 * Railway cron, whose role is read-mostly by design (0203).
 *
 * INERT WHILE PAID PLANS ARE CLOSED. Early access sells nothing, so nothing
 * here may charge a card or end a plan until the owner flips PAID_PLANS_OPEN:
 * the pass counts what it would have done (`inert: true`) and calls Stripe for
 * nothing. The same switch gates checkout and the change routes.
 *
 * DUNNING (§5.7). A failed payment starts a seven-day grace (the webhook stamps
 * `payment_failed_at` at the FIRST failure; the room shows the banner). Past it
 * the subscription is ended on Stripe; Stripe answers with
 * `customer.subscription.deleted` and the webhook returns the account to Free
 * and clears the clock — the plan column is never written here, and neither is
 * the clock: a clock cleared here would hide a deletion that never arrived.
 * Each pass first reads the subscription; one Stripe already ended is counted
 * `already_ended` and left for the webhook, one still live is ended.
 *
 * AUTO TOP-UP (§5.4) WAS REMOVED (CVL-388 S30, owner 2026-10-20): nothing here buys credits any more.
 *
 * NO STRIPE CONFIGURED: everything is counted and nothing is called. A pass is
 * bounded by `BUDGET_MS` so it always ends inside the function's time and
 * records its run; accounts are visited in a random order so none starves.
 */

export const JOB = 'billing-sweep';
/** ponytail: one flat budget under Vercel's function limit; shard by account if a pass ever fills it. */
export const BUDGET_MS = 40_000;

export interface BillingSweepDeps {
  store: PgDriver;
  stripe: StripeEnv | null;
  fetchImpl: typeof fetch;
  now?: Date;
  /** The one switch (paid-plans.ts); tests pass it. */
  paidPlansOpen?: boolean;
  log?: (line: string) => void;
}

export interface BillingSweepOutcome {
  inert: boolean;
  dunning: { due: number; cancelled: number; already_ended: number; failed: number };
  /** Pricing v2 V5: null with the switch off. */
  auto_scale: AutoScaleOutcome | null;
  /** True when the budget ran out before every account was visited. */
  truncated: boolean;
  /** CVL-400 row 11 (0447): stale plan-change markers settled from Stripe; unsettled ones stay. */
  markers?: { settled: number; unsettled: number };
}

const OLDEST_SITE = `(array_agg(w.id ORDER BY w.created_at, w.id))[1]::text`;

export async function runBillingSweep(deps: BillingSweepDeps): Promise<BillingSweepOutcome> {
  const { store, stripe, fetchImpl } = deps;
  const now = deps.now ?? new Date();
  const open = deps.paidPlansOpen ?? PAID_PLANS_OPEN;
  const log = deps.log ?? (() => {});
  const started = Date.now();
  const inBudget = () => Date.now() - started < BUDGET_MS;
  const out: BillingSweepOutcome = {
    inert: !open,
    dunning: { due: 0, cancelled: 0, already_ended: 0, failed: 0 },
    truncated: false,
    auto_scale: null,
  };

  // --- dunning: the grace ran out ------------------------------------------
  const due = await store.query<{ ws: string; sub: string }>(
    `SELECT ${OLDEST_SITE} AS ws, a.stripe_subscription_id AS sub
       FROM billing_accounts a JOIN workspaces w ON w.billing_account_id = a.id
      WHERE a.payment_failed_at IS NOT NULL
        AND a.payment_failed_at <= $1::timestamptz - make_interval(days => $2)
        AND a.stripe_subscription_id IS NOT NULL
      GROUP BY a.id ORDER BY random()`,
    [now.toISOString(), PAYMENT_GRACE_DAYS],
  );
  out.dunning.due = due.length;
  // CVL-400 row 28: no mode check here — Stripe's objects are mode-scoped, so a key of the other mode cannot find (or end) these subscriptions.
  if (open && stripe !== null) {
    for (const d of due) {
      if (!inBudget()) { out.truncated = true; break; }
      const status = await subscriptionStatus(stripe, d.sub, fetchImpl);
      if (!status.ok) {
        out.dunning.failed += 1;
        log(`${JOB}: could not read ${d.sub} after the grace: ${status.detail.slice(0, 200)}`);
        continue;
      }
      if (status.status === 'canceled') {
        // Stripe ended it already; the deletion event clears the clock when it lands.
        out.dunning.already_ended += 1;
        continue;
      }
      const ended = await cancelSubscriptionNow(stripe, d.sub, fetchImpl);
      if (ended.ok) out.dunning.cancelled += 1;
      else {
        out.dunning.failed += 1;
        log(`${JOB}: could not end ${d.sub} after the grace: ${ended.detail.slice(0, 200)}`);
      }
    }
  }

  // --- plan-change markers whose answer never came (0447) ----------------------
  // Settled here too, so a lost answer never holds an account until its owner's next change.
  // Only with a usable key: without one nothing can be read, and a guess would drop a downgrade.
  if (open && stripe !== null) {
    const stale = await store.query<{ ws: string }>(
      `SELECT ${OLDEST_SITE} AS ws FROM billing_accounts a JOIN workspaces w ON w.billing_account_id = a.id
        WHERE a.plan_change_at < $1::timestamptz - make_interval(mins => $2) GROUP BY a.id ORDER BY random()`,
      [now.toISOString(), IN_FLIGHT_MINUTES]);
    out.markers = { settled: 0, unsettled: 0 };
    const markersStarted = Date.now();
    for (const { ws } of stale) {
      // Its own budget (dunning, which is money, ran first), and one account never stops the rest.
      if (Date.now() - markersStarted > MARKER_BUDGET_MS) { out.truncated = true; break; }
      try {
        const entered = await enterChange({ store, stripe, fetchImpl }, ws, 'sweep', null);
        if (entered.kind === 'held') {
          await leaveChange(store, ws, entered.at);
          out.markers.settled += 1;
        } else {
          out.markers.unsettled += 1;
          log(`${JOB}: plan-change marker on ${ws} could not be settled yet`);
        }
      } catch (error) {
        out.markers.unsettled += 1;
        log(`${JOB}: plan-change marker on ${ws} failed to settle: ${String(error).slice(0, 200)}`);
      }
    }
  }

  // --- auto-scale (pricing v2 V5): up only, a day after the owner was emailed ---
  // (No mode check: as above, a key of the other mode cannot reach these subscriptions.)
  if (open && stripe !== null && pricingV2On()) {
    out.auto_scale = await runAutoScale(store, stripe, { now, fetchImpl, inBudget, log });
  }
  return out;
}
