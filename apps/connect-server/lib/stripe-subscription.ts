import { type PlanInterval, type SoldPlanId, planPriceUsd } from '../../../packages/db/src/plans.ts';
import type { StripeEnv } from './stripe-env.ts';
import { expectedAmountCents, lineName, readSubscription, stripeCall, subscriptionPeriodEnd, type ActiveSubscription, type PriceBook, type Purchase } from './stripe-client.ts';
import { planMetadata, prefixed } from './plan-metadata.ts';

/**
 * THE SUBSCRIPTION'S NEXT MOVE, ASKED OF STRIPE (pricing spec step 5):
 * cancel at the period end, schedule a cheaper tier for the period end,
 * release that schedule ("keep my plan"), and end a subscription now (the
 * billing sweep, when a failed payment's grace runs out).
 *
 * STILL NO SDK AND STILL NO CATALOGUE PRICES — `stripe-client.ts` argues both.
 * The scheduled tier's amount is `expectedAmountCents` off `plans.ts`, inline,
 * so what Stripe will charge from the period end is the figure the lineup
 * publishes, and the webhook re-prices the phase when it starts exactly as it
 * re-prices an upgrade.
 *
 * WHY A SCHEDULE AND NOT AN UPDATE. A cheaper tier applied now (even with
 * proration) takes away what the owner paid for; applied at renewal by us it
 * would race Stripe's own renewal invoice. A Subscription Schedule is Stripe's
 * instrument for "this price until the period ends, that price after": the
 * current phase keeps the current price to `current_period_end`, the next
 * phase carries the new price and OUR metadata, and when it starts Stripe
 * sends `customer.subscription.updated` with both — which the webhook already
 * turns into the tier on file. Probed in test mode on 2026-10-12:
 * `from_subscription` answers one phase (`start_date`, `end_date`, `items[].price`);
 * the update accepts inline `price_data` and per-phase `metadata`; `release`
 * detaches it and leaves the subscription as it was.
 */

export interface TierRef {
  readonly plan: SoldPlanId;
  readonly interval: PlanInterval;
  readonly visits: number | null;
}

type Refused = { readonly ok: false; readonly reason: 'stripe_refused'; readonly detail: string; readonly status?: number; readonly code?: string };

/** CVL-400: Stripe says for certain there is no such object (404 resource_missing) — the only refusal that may drop state. */
export function stripeGone(r: { status?: number; code?: string }): boolean {
  return r.status === 404 && r.code === 'resource_missing';
}

/**
 * CVL-400: the customer's newest subscription of ours that has not ended, any other status included
 * (past_due, unpaid, trialing). `unknown` when one exists but does not name our tier.
 */
export async function getLatestSubscription(
  stripe: StripeEnv,
  customerId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; subscription: ActiveSubscription | null } | { ok: true; unknown: true } | Refused> {
  // Paged to the end (newest first) until a live one: a customer may hold many ended ones.
  let after: string | null = null;
  let live: Record<string, unknown> | undefined;
  let more = false;
  for (let page = 0; page < 20 && !live; page += 1) {
    const q = new URLSearchParams({ customer: customerId, status: 'all', limit: '10', ...(after ? { starting_after: after } : {}) });
    const answer = await stripeCall(stripe, `/subscriptions?${q.toString()}`, { method: 'GET' }, fetchImpl);
    if (!answer.ok) return answer;
    const data = (answer.body.data as Array<Record<string, unknown>> | undefined) ?? [];
    live = data.find((o) => o.status !== 'canceled' && o.status !== 'incomplete_expired');
    more = answer.body.has_more === true && data.length > 0;
    if (live || !more) break;
    after = typeof data[data.length - 1]!.id === 'string' ? (data[data.length - 1]!.id as string) : null;
    if (after === null) return { ok: true, unknown: true };
  }
  // Still more after the page cap: "none" is not known.
  if (!live) return more ? { ok: true, unknown: true } : { ok: true, subscription: null };
  const read = readSubscription(live);
  return read === null ? { ok: true, unknown: true } : { ok: true, subscription: read };
}

/** CVL-400: Stripe said no for certain — a 4xx other than a conflict or a rate limit. No answer, a 5xx or a 409/429 may still have landed. */
export function definitelyRefused(r: { status?: number }): boolean {
  return r.status !== undefined && r.status >= 400 && r.status < 500 && r.status !== 409 && r.status !== 429;
}

const enc = encodeURIComponent;

/** The metadata the webhook reads back, as `phases[n][metadata][…]` pairs for a schedule phase. */
/**
 * A phase's metadata (plan-metadata.ts, the one builder). Both phases carry the referral code, as every plan writer
 * does (CVL-589). Admin A4 (R8 A): the price book version the phase is priced at; the webhook moves the pin to it.
 */
function phaseMetadata(
  prefix: string,
  tier: TierRef,
  workspaceId: string,
  actorUserId: string | null,
  priceVersion: number | null,
  referralCode: string | null,
): Array<readonly [string, string]> {
  return prefixed(`${prefix}[metadata]`, planMetadata({
    workspaceId, plan: tier.plan, interval: tier.interval, visits: tier.visits, actorUserId, priceVersion, referralCode,
  }));
}

/** The current phase's coupon(s), tax rates and trial, as `phases[0]` pairs, so the update keeps them. */
function carriedOver(phase: Record<string, unknown>): Array<readonly [string, string]> {
  const pairs: Array<readonly [string, string]> = [];
  const idOf = (v: unknown, key: string): string | null => {
    if (typeof v === 'string') return v;
    const o = v as Record<string, unknown> | null;
    const inner = o?.[key];
    if (typeof inner === 'string') return inner;
    return typeof (inner as { id?: unknown } | undefined)?.id === 'string' ? ((inner as { id: string }).id) : null;
  };
  (phase.discounts as unknown[] | undefined ?? []).forEach((d, i) => {
    const coupon = idOf(d, 'coupon');
    const promo = coupon === null ? idOf(d, 'promotion_code') : null;
    if (coupon !== null) pairs.push([`phases[0][discounts][${i}][coupon]`, coupon]);
    else if (promo !== null) pairs.push([`phases[0][discounts][${i}][promotion_code]`, promo]);
  });
  (phase.default_tax_rates as unknown[] | undefined ?? []).forEach((t, i) => {
    const id = typeof t === 'string' ? t : (t as { id?: unknown } | null)?.id;
    if (typeof id === 'string') pairs.push([`phases[0][default_tax_rates][${i}]`, id]);
  });
  if (typeof phase.trial_end === 'number') pairs.push(['phases[0][trial_end]', String(phase.trial_end)]);
  return pairs;
}

/** Cancel (or un-cancel) at the period end. Answers Stripe's own flag and period end, read off the updated subscription. */
export async function setCancelAtPeriodEnd(
  stripe: StripeEnv,
  subscriptionId: string,
  cancel: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; cancelAtPeriodEnd: boolean; periodEnd: Date | null } | Refused> {
  const answer = await stripeCall(
    stripe,
    `/subscriptions/${enc(subscriptionId)}`,
    { method: 'POST', pairs: [['cancel_at_period_end', String(cancel)]] },
    fetchImpl,
  );
  if (!answer.ok) return answer;
  return { ok: true, cancelAtPeriodEnd: answer.body.cancel_at_period_end === true, periodEnd: subscriptionPeriodEnd(answer.body) };
}

export interface ScheduleDowngradeRequest {
  readonly subscriptionId: string;
  /** The tier on file, repeated on the current phase so nothing about it moves. */
  readonly current: TierRef;
  readonly to: TierRef;
  readonly workspaceId: string;
  readonly actorUserId: string | null;
  /** CVL-589: the account's stored affiliate code (billing_accounts.affiliate_code), or null. Never the browser's. */
  readonly referralCode: string | null;
  /**
   * Admin A4 (R8 A) — the same schedule moves a subscriber to a newer price
   * book version: `book` prices phase 1 (instead of plans.ts) and names the
   * version on its metadata; `at` ends phase 0 at a later renewal than this
   * period's end (the first renewal after the notice period); `key` makes
   * every call idempotent (the move id). A downgrade passes none of them.
   */
  readonly book?: PriceBook;
  readonly at?: Date;
  readonly key?: string;
}

/**
 * Schedule a cheaper tier for the period end. Three calls: the schedule from
 * the subscription (which hands back its current phase), a product named like
 * every other line we sell, and the two phases.
 */
export async function scheduleDowngrade(
  stripe: StripeEnv,
  req: ScheduleDowngradeRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; scheduleId: string } | Refused> {
  const idem = (step: string) => (req.key ? { idempotencyKey: `${req.key}-${step}` } : {});
  const created = await stripeCall(stripe, '/subscription_schedules', { method: 'POST', pairs: [['from_subscription', req.subscriptionId]], ...idem('schedule') }, fetchImpl);
  if (!created.ok) {
    // CVL-400 review: no answer may still have made the schedule. One left attached would refuse every
    // later change, so the subscription is read and a schedule found on it released.
    if (!definitelyRefused(created)) {
      const sub = await stripeCall(stripe, `/subscriptions/${enc(req.subscriptionId)}`, { method: 'GET' }, fetchImpl);
      const orphan = sub.ok ? sub.body.schedule : null;
      if (typeof orphan === 'string') {
        const gone = await releaseSchedule(stripe, orphan, fetchImpl);
        if (!gone.ok) console.error(`[billing] schedule ${orphan} left by an unanswered create could not be released: ${gone.detail}`);
      }
    }
    return created;
  }
  const scheduleId = created.body.id;
  if (typeof scheduleId !== 'string') return { ok: false, reason: 'stripe_refused', detail: 'the schedule came back without an id' };
  // CVL-400 (CON-760): from here a refusal would leave a half-built schedule attached and
  // unrecorded, refusing every later change. It is released before the refusal is returned.
  const built = await buildPhases(stripe, req, scheduleId, created.body, idem, fetchImpl);
  if (built.ok) return built;
  const gone = await releaseSchedule(stripe, scheduleId, fetchImpl);
  if (gone.ok) return built;
  // Said, never silent: the half-built schedule is still attached.
  console.error(`[billing] half-built schedule ${scheduleId} could not be released: ${gone.detail}`);
  return { ...built, detail: `${built.detail}; schedule ${scheduleId} could not be released (${gone.detail})` };
}

async function buildPhases(
  stripe: StripeEnv,
  req: ScheduleDowngradeRequest,
  scheduleId: string,
  created: Record<string, unknown>,
  idem: (step: string) => { idempotencyKey?: string },
  fetchImpl: typeof fetch,
): Promise<{ ok: true; scheduleId: string } | Refused> {
  const phase = (created.phases as Array<Record<string, unknown>> | undefined)?.[0];
  const priceId = (phase?.items as Array<{ price?: unknown }> | undefined)?.[0]?.price;
  if (typeof phase?.start_date !== 'number' || typeof phase?.end_date !== 'number' || typeof priceId !== 'string') {
    return { ok: false, reason: 'stripe_refused', detail: 'the schedule came back without its current phase' };
  }

  const purchase: Purchase = { kind: 'plan', plan: req.to.plan, interval: req.to.interval, visits: req.to.visits };
  const product = await stripeCall(stripe, '/products', { method: 'POST', pairs: [['name', lineName(purchase)], ['metadata[cvl_plan]', req.to.plan]], ...idem('product') }, fetchImpl);
  if (!product.ok) return product;
  const productId = product.body.id;
  if (typeof productId !== 'string') return { ok: false, reason: 'stripe_refused', detail: 'the product came back without an id' };

  const pairs: Array<readonly [string, string]> = [
    // When the last phase ends the subscription carries on at that price, unscheduled.
    ['end_behavior', 'release'],
    // Phase 0: what is on file, exactly as it is, to the period end.
    ['phases[0][start_date]', String(phase.start_date)],
    ['phases[0][end_date]', String(req.at ? Math.floor(req.at.getTime() / 1000) : phase.end_date)],
    ['phases[0][items][0][price]', priceId],
    ['phases[0][items][0][quantity]', '1'],
    ...phaseMetadata('phases[0]', req.current, req.workspaceId, null, null, req.referralCode),
    // STRIPE UNSETS WHAT THE UPDATE OMITS, and updating the current phase
    // updates the subscription itself: a promo coupon, a tax rate or a trial
    // on file is carried over or it is gone (review 2026-10-12).
    ...carriedOver(phase),
    // Phase 1: the cheaper tier from the period end, nothing prorated (nothing
    // is owed: the old price was paid to the day the new one starts), ONE
    // period long — after it the schedule releases and the subscription runs
    // on at that price, unscheduled, so a later change finds no schedule.
    ['phases[1][items][0][price_data][currency]', 'usd'],
    ['phases[1][items][0][price_data][product]', productId],
    ['phases[1][items][0][price_data][unit_amount]', String(expectedAmountCents(purchase, req.book ?? null))],
    ['phases[1][items][0][price_data][recurring][interval]', req.to.interval],
    ['phases[1][items][0][quantity]', '1'],
    // "One period" the way this account's Stripe API version says it: `duration`
    // (one interval of the new price). `iterations` is unknown to it — the live
    // test-mode run of 2026-10-13 answered "400 Received unknown parameter:
    // phases[iterations]"; the shape probes of the 12th predated that line.
    ['phases[1][duration][interval]', req.to.interval],
    ['phases[1][duration][interval_count]', '1'],
    ['phases[1][proration_behavior]', 'none'],
    ...phaseMetadata('phases[1]', req.to, req.workspaceId, req.actorUserId, req.book?.version ?? null, req.referralCode),
  ];
  const updated = await stripeCall(stripe, `/subscription_schedules/${enc(scheduleId)}`, { method: 'POST', pairs, ...idem('phases') }, fetchImpl);
  return updated.ok ? { ok: true, scheduleId } : updated;
}

/** One subscription by id (A4: a price book move reads the one on file, active or not), with the workspace it names. */
export async function getSubscription(
  stripe: StripeEnv,
  subscriptionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; subscription: ActiveSubscription | null; workspaceId: string | null } | Refused> {
  const answer = await stripeCall(stripe, `/subscriptions/${enc(subscriptionId)}`, { method: 'GET' }, fetchImpl);
  if (!answer.ok) return answer;
  const ws = (answer.body.metadata as Record<string, unknown> | undefined)?.workspace_id;
  return { ok: true, subscription: readSubscription(answer.body), workspaceId: typeof ws === 'string' ? ws : null };
}

/** "Keep my plan": the schedule is released and the subscription stays as it is today. */
export async function releaseSchedule(stripe: StripeEnv, scheduleId: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: true } | Refused> {
  const answer = await stripeCall(stripe, `/subscription_schedules/${enc(scheduleId)}/release`, { method: 'POST', pairs: [] }, fetchImpl);
  return answer.ok ? { ok: true } : answer;
}

/** The subscription's status on Stripe (`active`, `past_due`, `canceled`, …): what the sweep reads before ending one. */
export async function subscriptionStatus(
  stripe: StripeEnv,
  subscriptionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; status: string } | Refused> {
  const answer = await stripeCall(stripe, `/subscriptions/${enc(subscriptionId)}`, { method: 'GET' }, fetchImpl);
  if (!answer.ok) return answer;
  return typeof answer.body.status === 'string'
    ? { ok: true, status: answer.body.status }
    : { ok: false, reason: 'stripe_refused', detail: 'the subscription came back without a status' };
}

/** End the subscription now. Stripe then sends `customer.subscription.deleted`, and the webhook returns the workspace to Free. */
export async function cancelSubscriptionNow(stripe: StripeEnv, subscriptionId: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: true } | Refused> {
  const answer = await stripeCall(stripe, `/subscriptions/${enc(subscriptionId)}`, { method: 'DELETE' }, fetchImpl);
  return answer.ok ? { ok: true } : answer;
}

/* ------------------------------------------------------------------------- *
 * Changing the plan on file — the one subscription, re-priced (moved from stripe-client.ts)
 * ------------------------------------------------------------------------- */

/**
 * What a requested change is, against what is on file. A cheaper tier is a
 * DOWNGRADE, which is not a change made now: it is scheduled for the period
 * end by `POST /connect/billing/downgrade` (spec §5.6, `stripe-subscription.ts`),
 * and the change route refuses it so the owner is sent there.
 */
export function planChangeVerdict(
  onFile: Pick<ActiveSubscription, 'plan' | 'interval' | 'visits'>,
  to: { readonly plan: SoldPlanId; readonly interval: PlanInterval; readonly visits: number | null },
): 'same_plan' | 'downgrade' | 'change' {
  // The same tier at the same Scale step: only the interval can change.
  if (onFile.plan === to.plan && onFile.visits === to.visits) return onFile.interval === to.interval ? 'same_plan' : 'change';
  // A cheaper tier, or a smaller step of the same one, is a downgrade.
  return planPriceUsd(to.plan, 'month', to.visits) < planPriceUsd(onFile.plan, 'month', onFile.visits)
    ? 'downgrade'
    : 'change';
}

export interface PlanChangeRequest {
  readonly subscriptionId: string;
  readonly itemId: string;
  readonly plan: SoldPlanId;
  readonly interval: PlanInterval;
  /** The Scale step; null on every other tier. */
  readonly visits: number | null;
  readonly workspaceId: string;
  readonly actorUserId: string | null;
  /** CVL-589: the account's stored affiliate code (billing_accounts.affiliate_code), or null. Never the browser's. */
  readonly referralCode: string | null;
  /** A4: the account's pinned price book version; the item is priced from it and named on the metadata. */
  readonly book?: PriceBook;
  /** CVL-400: this attempt's idempotency key (one per claimed change). */
  readonly key?: string;
}

export type PlanChangeResult =
  | { readonly ok: true }
  | Refused;

/**
 * Re-price the one item on the subscription to the new tier and interval.
 *
 * STILL NO CATALOGUE PRICES — the amount is `expectedAmountCents` off `PLANS`,
 * inline, for the reason the file header gives. A subscription item's
 * `price_data` takes a product ID rather than a name (Checkout's `product_data`
 * shortcut does not exist here), so a Product carrying the tier's label is made
 * first; Checkout makes one per session the same way, only implicitly.
 *
 * `always_invoice`: the prorated difference is invoiced NOW, so an upgrade is
 * paid for the moment it applies. `error_if_incomplete`: if that invoice does
 * not pay, Stripe refuses the whole update and nothing changes — which is why
 * a declined card is a refusal here and never a half-applied plan. The webhook
 * (`customer.subscription.updated`) then records the tier, re-pricing the item
 * against `plans.ts` exactly as it does a completed session.
 */
export async function changeSubscriptionPlan(
  stripe: StripeEnv,
  req: PlanChangeRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<PlanChangeResult> {
  const purchase: Purchase = { kind: 'plan', plan: req.plan, interval: req.interval, visits: req.visits };
  const product = await stripeCall(
    stripe,
    '/products',
    { method: 'POST', pairs: [['name', lineName(purchase)], ['metadata[cvl_plan]', req.plan]], ...(req.key ? { idempotencyKey: `${req.key}-product` } : {}) },
    fetchImpl,
  );
  if (!product.ok) return product;
  const productId = product.body.id;
  if (typeof productId !== 'string') {
    return { ok: false, reason: 'stripe_refused', detail: 'the product came back without an id' };
  }
  const pairs: Array<readonly [string, string]> = [
    ['items[0][id]', req.itemId],
    ['items[0][price_data][currency]', 'usd'],
    ['items[0][price_data][product]', productId],
    ['items[0][price_data][unit_amount]', String(expectedAmountCents(purchase, req.book ?? null))],
    ['items[0][price_data][recurring][interval]', req.interval],
    ['proration_behavior', 'always_invoice'],
    ['payment_behavior', 'error_if_incomplete'],
    // The same metadata Checkout put on the subscription, brought up to date,
    // so the webhook and every later renewal invoice read the new tier (plan-metadata.ts, the one builder).
    ...prefixed('metadata', planMetadata({
      workspaceId: req.workspaceId, plan: req.plan, interval: req.interval, visits: req.visits, actorUserId: req.actorUserId,
      priceVersion: req.book?.version ?? null, referralCode: req.referralCode,
    })),
  ];
  // CVL-400: one Idempotency-Key per attempt, so a retried or doubled request is ONE charge.
  const updated = await stripeCall(
    stripe,
    `/subscriptions/${encodeURIComponent(req.subscriptionId)}`,
    { method: 'POST', pairs, ...(req.key ? { idempotencyKey: `${req.key}-update` } : {}) },
    fetchImpl,
  );
  return updated.ok ? { ok: true } : updated;
}
