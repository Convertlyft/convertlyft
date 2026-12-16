import type { PgDriver } from './connections-store.ts';
import { getActiveSubscription, type Purchase } from './stripe-client.ts';
import { canTakePayment, type StripeEnv } from './stripe-env.ts';
import { billedByShopify, getStripeCustomer, getSubscriptionState } from '../../../packages/db/src/workspace-plan.ts';
import { capRefusal, compedFor } from '../../../packages/db/src/auto-scale.ts';
import { EXTRA_VISITS_FLAG, PRO_STEPS, monthlyLimitRequired } from '../../../packages/db/src/pricing-v2.ts';
import { EXTRA_VISITS, upgradeWords } from '../../../packages/db/src/owner-words.ts';
import { isFlagOn } from '../../../packages/db/src/runtime-flags.ts';

/**
 * [removed when published: a note that named a real site or a private business detail]
 * is Auto-scale's (auto_scale_cap_usd, capRefusal); this is where checkout, a plan change and the limit route ask for
 * it. Behind the runtime flag extra_visits (default off): off, nothing here asks for or carries anything.
 */

/** The refusal when the top step on monthly billing is bought or moved to without a limit. */
export const limitNeededReason = (): string => upgradeWords(EXTRA_VISITS.limitNeeded, { top: PRO_STEPS.at(-1)!.visits });

type PlanPurchase = Extract<Purchase, { kind: 'plan' }>;
export type LimitAnswer =
  | { ok: true; capUsd: number | null }
  | { ok: false; body: { error: 'limit_required' | 'bad_cap'; reason: string } };

/**
 * The limit a plan purchase or change on `ws` carries: null when this plan needs none (or the flag is off, or the
 * account is comped: owner rule Q19), the limit rounded to the cent the column stores, or a refusal (409) the room
 * says in words. The flag and the comp are read only for the top step on monthly billing, so no other purchase pays
 * for the reads.
 */
export async function limitForPlan(store: PgDriver, ws: string, purchase: PlanPurchase, raw: unknown): Promise<LimitAnswer> {
  if (!monthlyLimitRequired(purchase.plan, purchase.visits, purchase.interval)) return { ok: true, capUsd: null };
  if (!(await isFlagOn(store as never, EXTRA_VISITS_FLAG))) return { ok: true, capUsd: null };
  if (await compedFor(store as never, ws)) return { ok: true, capUsd: null };
  if (raw === undefined || raw === null) return { ok: false, body: { error: 'limit_required', reason: limitNeededReason() } };
  const capUsd = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw * 100) / 100 : Number.NaN;
  const refused = capRefusal(capUsd, purchase.visits, purchase.interval);
  return refused ? { ok: false, body: { error: 'bad_cap', reason: refused } } : { ok: true, capUsd };
}

/**
 * Whether what is coming needs a limit, beyond the plan column: a downgrade scheduled onto the top step, monthly (the
 * pending note, until its phase lands), or the subscription Stripe has on file there (the column lags it until the
 * webhook lands, so a change to 500k then "off" could leave 500k with none). Never for a comp or Shopify-billed.
 * Null: Stripe did not answer, and the caller refuses rather than guess.
 */
export async function liveNeedsLimit(deps: { store: PgDriver; stripe: StripeEnv | null; fetchImpl?: typeof fetch }, ws: string): Promise<boolean | null> {
  if (!canTakePayment(deps.stripe) || (await billedByShopify(deps.store, ws)) || (await compedFor(deps.store as never, ws))) return false;
  const pending = (await getSubscriptionState(deps.store, ws)).pending;
  if (pending !== null && monthlyLimitRequired(pending.plan, pending.visits, pending.interval)) return true;
  const customer = await getStripeCustomer(deps.store, ws);
  if (customer === null) return false;
  const live = await getActiveSubscription(deps.stripe, customer, deps.fetchImpl);
  if (!live.ok) return null;
  const s = live.subscription;
  return s !== null && monthlyLimitRequired(s.plan, s.visits, s.interval);
}

/** The webhook's read of `cvl_monthly_limit`: the limit to store with the plan bought, or null (absent or invalid). */
export function limitFromMetadata(raw: unknown, purchase: Purchase): number | null {
  if (typeof raw !== 'string' || purchase.kind !== 'plan' || !monthlyLimitRequired(purchase.plan, purchase.visits, purchase.interval)) return null;
  const capUsd = Number(raw);
  return Number.isFinite(capUsd) && capRefusal(capUsd, purchase.visits, purchase.interval) === null ? capUsd : null;
}
