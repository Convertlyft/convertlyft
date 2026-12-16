import { EXTRA_VISITS_USD_PER_1000, PRO_STEPS } from './pricing-v2';

/**
 * CVL-590 (CVL-585 S6; owner grill Q16–Q19, 2026-10-29; GLOSSARY D34): what one account owes for one month's visits
 * above the top step. Pure: the job (extra-visits-job.ts) reads the account and the month and acts on the answer.
 *
 * amount = (visits − the top step) / 1,000 × EXTRA_VISITS_USD_PER_1000, in whole cents rounded down, and never more
 * than the account's monthly limit less the step's own price (the limit covers the whole month's bill). Each month
 * stands alone: nothing charged before changes what a month owes.
 *
 * Who is charged mirrors auto-scale.ts LIMIT_REQUIRED_WHERE (a paid monthly Stripe subscription at the top step, never
 * a comp, never Shopify-billed); the job selects with that SQL, and this says why everyone else is not.
 */
export interface ChargeAccount {
  plan: string | null;
  plan_visits: number | null;
  plan_interval: string | null;
  stripe_subscription_id: string | null;
  billing_source: string | null;
  /** An admin override in force (auto-scale.ts COMPED): never charged, even over a paying subscription. */
  comped: boolean;
  /** The monthly limit (billing_accounts.auto_scale_cap_usd). */
  limit_usd: number | null;
}

export type NoChargeReason =
  | 'comp'
  | 'shopify'
  | 'no_subscription'
  | 'not_top_step'
  | 'yearly'
  | 'no_limit'
  | 'within_step'
  | 'limit_reached'
  | 'under_a_cent';

export type ExtraVisitsDecision =
  | { kind: 'charge'; cents: number; extraVisits: number; capped: boolean }
  | { kind: 'none'; reason: NoChargeReason };

const TOP = PRO_STEPS.at(-1)!;
const CENTS_PER_1000 = Math.round(EXTRA_VISITS_USD_PER_1000 * 100);

export function decideExtraVisits(a: ChargeAccount, visits: number): ExtraVisitsDecision {
  const none = (reason: NoChargeReason) => ({ kind: 'none', reason }) as const;
  if (a.comped) return none('comp');
  if (a.billing_source === 'shopify') return none('shopify');
  if (!a.stripe_subscription_id) return none('no_subscription');
  if (a.plan !== 'pro' || a.plan_visits !== TOP.visits) return none('not_top_step');
  if (a.plan_interval !== 'month') return none('yearly');
  if (a.limit_usd == null) return none('no_limit');
  const extraVisits = Math.floor(visits) - TOP.visits;
  if (extraVisits <= 0) return none('within_step');
  const room = Math.round(a.limit_usd * 100) - TOP.priceUsdMonthly * 100;
  if (room <= 0) return none('limit_reached');
  const owed = Math.floor((extraVisits * CENTS_PER_1000) / 1000);
  const cents = Math.min(owed, room);
  if (cents < 1) return none('under_a_cent');
  return { kind: 'charge', cents, extraVisits, capped: owed > room };
}
