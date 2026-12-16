import type { PgDriver } from './connections-store.ts';
import type { StripeEnv } from './stripe-env.ts';
import { getActiveSubscription } from './stripe-client.ts';
import { changeSubscriptionPlan } from './stripe-subscription.ts';
import { autoScaleAccounts, autoScaleTarget, stampAutoScaled } from '../../../packages/db/src/auto-scale.ts';
import { previousMonth, utcMonth } from '../../../packages/db/src/usage-counters.ts';
import { storedAffiliateCode } from './plan-metadata.ts';

/**
 * PRICING V2 — V5: the move itself, run by the billing sweep (switch on, paid plans open, Stripe set).
 *
 * UP ONLY, NEVER ABOVE THE OWNER'S LIMIT (packages/db/src/auto-scale.ts). EMAILED FIRST: an account
 * moves only when its owners were sent "auto_scale_soon" for this month and this target at least a day
 * ago (the lifecycle sweep sends it). A pending downgrade or price-book move is the owner's decision
 * and changeSubscriptionPlan would discard it, so such an account is left alone. A declined card
 * changes nothing (error_if_incomplete) and the next run tries again. The webhook records the step.
 */
export interface AutoScaleOutcome { moved: number; waiting_email: number; pending: number; declined: number; failed: number }

export const EMAIL_LEAD_HOURS = 24;

export async function runAutoScale(
  store: PgDriver,
  stripe: StripeEnv,
  opts: { now: Date; fetchImpl?: typeof fetch; inBudget: () => boolean; log: (line: string) => void },
): Promise<AutoScaleOutcome> {
  const out: AutoScaleOutcome = { moved: 0, waiting_email: 0, pending: 0, declined: 0, failed: 0 };
  const month = utcMonth(opts.now);
  for (const a of await autoScaleAccounts(store as never, month, previousMonth(month))) {
    if (!opts.inBudget()) break;
    const target = autoScaleTarget(a.plan_visits, a.this_month, a.cap);
    if (!target || !a.customer) continue;
    if (a.pending) { out.pending += 1; continue; }
    const [told] = await store.query<{ ok: boolean }>(
      `select true as ok from lifecycle_email_log l join workspaces w on w.id = l.workspace_id
        where w.billing_account_id = $1::uuid and l.kind = 'auto_scale_soon' and l.key = $2 and l.outcome = 'sent'
          and l.claimed_at <= $3::timestamptz - make_interval(hours => $4) limit 1`,
      [a.account_id, `${month.slice(0, 7)}:${target.visits}`, opts.now.toISOString(), EMAIL_LEAD_HOURS],
    );
    if (!told) { out.waiting_email += 1; continue; }
    const live = await getActiveSubscription(stripe, a.customer, opts.fetchImpl);
    if (!live.ok || !live.subscription) { out.failed += 1; continue; }
    const moved = await changeSubscriptionPlan(stripe, {
      subscriptionId: live.subscription.id, itemId: live.subscription.itemId,
      plan: 'pro', interval: 'month', visits: target.visits, workspaceId: a.ws, actorUserId: null,
      referralCode: await storedAffiliateCode(store as never, a.ws),
    }, opts.fetchImpl);
    if (!moved.ok) {
      out.declined += 1;
      opts.log(`auto-scale: ${a.account_id} → ${target.visits} refused: ${moved.detail.slice(0, 200)}`);
      continue;
    }
    await stampAutoScaled(store as never, a.account_id, a.plan_visits);
    out.moved += 1;
  }
  return out;
}
