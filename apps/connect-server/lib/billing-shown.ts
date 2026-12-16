import type { PgDriver } from './connections-store.ts';
import type { rawBilling } from './billing-payload.ts';
import { v2Billing } from './billing-tiers-payload.ts';
import { accountAllowances } from '../../../packages/db/src/allowances.ts';
import { compedFor, getAutoScaleCap, limitRequiredFor } from '../../../packages/db/src/auto-scale.ts';
import { EXTRA_VISITS_FLAG, EXTRA_VISITS_USD_PER_1000, MONTHLY_LIMIT_DEFAULT_USD, PRO_STEPS } from '../../../packages/db/src/pricing-v2.ts';
import { isFlagOn } from '../../../packages/db/src/runtime-flags.ts';
import { scrubCredits } from '../../../packages/db/src/pricing-v2-scrub.ts';

/** Pricing v2 (V2): allowances instead of credits (billing-tiers-payload.ts v2Billing). CVL-448 (a): always, switch or not. */
export async function shownBilling(store: PgDriver, ws: string, raw: ReturnType<typeof rawBilling>) {
  const plan = raw.plan as { key?: string; interval?: string | null } | null;
  // The scrub catches what v2Billing does not name (fits.basis.credits …): no credit figure leaves, by any key.
  return scrubCredits(v2Billing(raw, await accountAllowances(store as never, ws), {
    monthly_cap_usd: await getAutoScaleCap(store as never, ws),
    allowed: plan?.key === 'pro' && plan.interval === 'month',
    ...(await monthlyLimit(store, ws)),
  }));
}

/**
 * CVL-588 S7: the monthly limit on the top step (billing-tiers-payload.ts RawAutoScale). With extra_visits off, nothing:
 * the payload is master's. A comped account is never asked (Q19): false and nulls, so the picker shows no field.
 */
async function monthlyLimit(store: PgDriver, ws: string) {
  if (!(await isFlagOn(store as never, EXTRA_VISITS_FLAG))) return {};
  if (await compedFor(store as never, ws)) return { limit_required: false, default_usd: null, limit_step_visits: null, extra_visits_usd_per_1000: null };
  return {
    limit_required: await limitRequiredFor(store as never, ws),
    default_usd: MONTHLY_LIMIT_DEFAULT_USD,
    limit_step_visits: PRO_STEPS.at(-1)!.visits,
    extra_visits_usd_per_1000: EXTRA_VISITS_USD_PER_1000,
  };
}

