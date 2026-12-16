import {
  PLANS,
  SCALE_STEPS,
  TOPUP_CREDITS_PER_PACK,
  TOPUP_USD_PER_PACK,
  type PlanInterval,
  type SoldPlanId,
  isPlanInterval,
  isScaleStep,
  isSoldPlanId,
  planEntitlements,
  planPriceUsd,
} from '../../../packages/db/src/plans.ts';
import { versionAmountCents, type PriceVersion } from '../../../packages/db/src/price-book.ts';
import { PRO_STEPS, isProStep, pricingV2On } from '../../../packages/db/src/pricing-v2.ts';
import { createHash } from 'node:crypto';
import type { StripeEnv } from './stripe-env.ts';
import { referralPairs } from './plan-metadata.ts';

/** What a session is priced against: the account's pinned price book version (admin A4, R7 A). */
export type PriceBook = Pick<PriceVersion, 'version' | 'plans' | 'packUsd'>;

/**
 * CHECKOUT, IN SANDBOX — the smallest thing that can take a test payment.
 *
 * NO SDK, DELIBERATELY. This service already hand-rolls GitHub's App JWT, its
 * webhook HMAC and Google's OAuth transport; a Stripe SDK would be the first
 * vendor library in it, for two HTTP calls and one HMAC. The REST API is a
 * form-encoded POST with a bearer token, and writing it out means the webhook's
 * signature check is OURS — which matters, because that check is the whole
 * authentication of the route that grants credits, and a check you cannot read
 * is a check you cannot test.
 *
 * PRICES ARE INLINE (`price_data`), NOT Price objects created in the dashboard.
 * §11.3 is "one vocabulary, verbatim on every surface" and `plans.ts` is where
 * that vocabulary lives — a Price object in Stripe would be a SECOND copy of
 * every figure, in a place no test can see, that drifts silently the first time
 * a tier changes. Building the line item from `PLANS` means the amount Stripe
 * charges is derived from the same constant the pricing page renders, and
 * `tests/plans.test.ts` already pins that constant to the document.
 *
 * THE AMOUNT IS DERIVED HERE AND CHECKED AGAIN IN THE WEBHOOK. A caller names a
 * TIER or a NUMBER OF PACKS, never a price — there is no field on the wire that
 * a client could put a dollar figure in. `expectedAmountCents` is exported so
 * the webhook can re-derive it and refuse a completed session whose total does
 * not match, which is the one check that makes "trust the metadata" safe.
 *
 * FREE CANNOT BE BOUGHT. It costs nothing, so a checkout for it would be a
 * session for $0 that grants a tier — a paywall with the gate left open, which
 * is the failure `workspace-plan.ts` refused to ship a plan-change route for.
 */

const STRIPE_API = 'https://api.stripe.com/v1';

/** Every call names its API version instead of taking the account's default.
 *  The sandbox defaults to this one and every shape this service reads was
 *  probed on it (2026-10-12); the live account defaults to an older one, so
 *  unpinned, the key change at the phase switch would change the payloads.
 *  The live webhook endpoint is created with the same `api_version`. */
export const STRIPE_API_VERSION = '2026-08-26.dahlia';

/** C11 (SPEED-SCALE-BUILD): a Stripe call that has not answered in 10 s is
 *  given up and reported as refused, instead of holding the request open. */
export const STRIPE_TIMEOUT_MS = 10_000;

export type Purchase =
  /** 0268: `visits` is the Scale step bought (one of SCALE_STEPS); null on every other tier. */
  | { readonly kind: 'plan'; readonly plan: SoldPlanId; readonly interval: PlanInterval; readonly visits: number | null }
  | { readonly kind: 'topup'; readonly packs: number };

/**
 * The Scale step a body or a metadata field names: the ladder's own value, the
 * base step when it says nothing, and `null` — refused, never rounded — for
 * anything else. Not Scale: null (a step on another tier is ignored).
 */
export function readStep(plan: SoldPlanId, raw: unknown, v2: boolean = pricingV2On()): number | null | undefined {
  // Pricing v2 (behind CVL_PRICING_V2): Pro is bought by visit step, the same way Scale was.
  if (plan === 'pro' && v2) {
    if (raw == null || raw === '') return PRO_STEPS[0]!.visits;
    const n = typeof raw === 'string' ? Number(raw) : raw;
    return isProStep(n) ? n : undefined;
  }
  if (plan !== 'scale') return null;
  if (raw == null || raw === '') return SCALE_STEPS[0]!.visits;
  const n = typeof raw === 'string' ? Number(raw) : raw;
  return isScaleStep(n) ? n : undefined;
}

/** The most packs one press may buy. A typo guard: it stops `100` where `1` was
 *  meant becoming a $500 charge, and it is far above any real purchase. */
export const MAX_PACKS = 20;

/** What a caller sent, read at the boundary. `null` when it is not a purchase
 *  this product sells — never a guess, and never a default tier. */
export function readPurchase(body: Record<string, unknown> | null): Purchase | null {
  const kind = body?.kind;
  if (kind === 'plan') {
    const plan = body?.plan;
    // The interval is one of the two words we sell, or the month when the
    // caller says nothing. Anything else is refused rather than rounded to
    // the nearest thing Stripe would accept.
    const interval = body?.interval ?? 'month';
    if (!isPlanInterval(interval)) return null;
    // Free is refused with everything else that is not a paid tier: it is a
    // real plan id, and that is exactly why the check is by PRICE below rather
    // than by name here. A legacy tier is a real plan id too, and is not sold
    // (0268): `isSoldPlanId` is the purchase boundary.
    if (!isSoldPlanId(plan) || PLANS[plan].priceUsdMonthly <= 0) return null;
    const visits = readStep(plan, body?.visits);
    return visits === undefined ? null : { kind: 'plan', plan, interval, visits };
  }
  if (kind === 'topup') {
    const packs = body?.packs;
    return typeof packs === 'number' && Number.isInteger(packs) && packs >= 1 && packs <= MAX_PACKS
      ? { kind: 'topup', packs }
      : null;
  }
  return null;
}

/** In cents, because that is the only unit Stripe accepts and rounding a
 *  dollar figure at the call site is how a $19 plan becomes $18.99. */
export function expectedAmountCents(purchase: Purchase, book: PriceBook | null = null): number {
  // A4: priced from the version when one is given; null (the version has no such row) is NaN, which no total equals.
  // Pricing v2: a v2 Pro step is priced from pricing-v2.ts; the v2 book stays a draft until launch (V9).
  const v2Pro = purchase.kind === 'plan' && purchase.plan === 'pro' && pricingV2On();
  if (book !== null && !v2Pro) return versionAmountCents(book, purchase) ?? Number.NaN;
  return purchase.kind === 'plan'
    ? planPriceUsd(purchase.plan, purchase.interval, purchase.visits) * 100
    : purchase.packs * TOPUP_USD_PER_PACK * 100;
}

/** What the buyer sees on the Stripe page. The product's own words, and the
 *  same label the lineup publishes — the Scale step named, and "(yearly)"
 *  when that is what they chose. Exported for the schedule's next phase
 *  (`stripe-subscription.ts`), which names its product the same way. */
export function lineName(purchase: Purchase): string {
  if (purchase.kind !== 'plan') return `Convertlyft credits — ${TOPUP_CREDITS_PER_PACK.toLocaleString('en-US')} credits`;
  const step = purchase.visits === null ? '' : ` — ${purchase.visits.toLocaleString('en-US')} visits a month`;
  return `Convertlyft ${planEntitlements(purchase.plan, purchase.visits)!.label}${step}${purchase.interval === 'year' ? ' (yearly)' : ''}`;
}

export interface CheckoutRequest {
  readonly purchase: Purchase;
  readonly workspaceId: string;
  /** Recorded on the session so the receipt can name who pressed. */
  readonly actorUserId: string | null;
  /** CVL-589: the account's stored affiliate code (billing_accounts.affiliate_code), or null. Never the browser's. */
  readonly referralCode: string | null;
  /** Where Stripe sends the browser back to. Built by the route from the
   *  dashboard's own origin — never from a client-supplied URL, which would be
   *  an open redirect wearing a payment flow's clothes. */
  readonly successUrl: string;
  readonly cancelUrl: string;
  /**
   * The Stripe customer already on file for the billing account (0148), or null.
   * Named on every Checkout so a plan, its invoices and a pack's saved card all
   * live on ONE customer: walked 2026-10-14, a pack without it made a second
   * customer, and the subscriber's room then read a customer with no subscription.
   */
  readonly customerId?: string | null;
  /** The signed-in buyer's email, filled in when no customer is on file yet. */
  readonly customerEmail?: string | null;
  /**
   * 0255 (R6 A): a discount code we have ALREADY validated and reserved. It is
   * attached as `discounts[0][coupon]`; Stripe's own promotion-code box
   * (`allow_promotion_codes`) is never offered, so every discounted session is
   * one our validator saw first. The session expires with the reservation.
   */
  readonly discount?: {
    readonly couponId: string;
    readonly redemptionId: string;
    /** 100% off: the total can be 0, so Stripe must not insist on a card. */
    readonly zeroTotal: boolean;
    readonly expiresAt: Date;
    /** A4 (R7 A): the promo the reservation is for, carried on the metadata beside the version. */
    readonly promoId?: string;
  };
  /**
   * A4 (R7 A): the price book version this session is priced at — the account's
   * pinned one, which the room displayed. Its id rides on the session and
   * subscription metadata; the webhook re-derives the amount from it.
   */
  readonly book?: PriceBook;
  /** Q43: the billing account the workspace belongs to, named on a pack's invoice. */
  readonly billingAccountId?: string | null;
  /** CVL-588 S7: the monthly limit chosen for the top step, monthly; the webhook stores it on completion. */
  readonly monthlyLimitUsd?: number;
}

export type CheckoutResult =
  | { readonly ok: true; readonly id: string; readonly url: string }
  | { readonly ok: false; readonly reason: 'stripe_refused' | 'no_url'; readonly detail: string };

/**
 * Form-encode a nested params object the way Stripe's API expects
 * (`line_items[0][price_data][unit_amount]`). Flat pairs only — every caller
 * below builds the bracketed names itself, which keeps the shape readable
 * against Stripe's documentation instead of hiding it in a serializer.
 */
export function form(pairs: ReadonlyArray<readonly [string, string]>): string {
  return pairs
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

/**
 * The metadata the webhook reads back. Set by us, echoed by Stripe, and proven
 * to have come from Stripe by the signature — so it cannot be tampered with in
 * the browser. The amount is re-derived and compared anyway (see the header).
 */
export function checkoutMetadata(req: CheckoutRequest): ReadonlyArray<readonly [string, string]> {
  const { purchase, workspaceId, actorUserId } = req;
  const pairs: Array<readonly [string, string]> = [
    ['workspace_id', workspaceId],
    ['cvl_kind', purchase.kind],
  ];
  if (purchase.kind === 'plan') {
    pairs.push(['cvl_plan', purchase.plan]);
    // The interval rides along so the webhook prices the completed session
    // against the same figure, rather than assuming a month. So does the step.
    pairs.push(['cvl_interval', purchase.interval]);
    if (purchase.visits !== null) pairs.push(['cvl_visits', String(purchase.visits)]);
  } else pairs.push(['cvl_packs', String(purchase.packs)]);
  if (actorUserId !== null) pairs.push(['cvl_actor', actorUserId]);
  // The reservation the webhook re-derives the discount from (our record, not the session's).
  if (req.discount) pairs.push(['cvl_promo_redemption', req.discount.redemptionId]);
  if (req.discount?.promoId) pairs.push(['cvl_promo_id', req.discount.promoId]);
  if (req.book) pairs.push(['cvl_price_version', String(req.book.version)]);
  // CVL-589: the account's affiliate (plan-metadata.ts), on the session and, through it, the subscription or the
  // top-up's payment. OpenPartner credits the payments through the Customer (tagAffiliateCustomer, CVL-586).
  pairs.push(...referralPairs(req.referralCode));
  return pairs;
}

/** CVL-586: the Customer metadata OpenPartner reads to credit a payment (its stripe-webhook.ts customerUserId). */
export const OPENPARTNER_USER_KEY = 'openpartner_user_id';

/**
 * CVL-586: put the account's id on its Stripe Customer BEFORE its first Checkout, so OpenPartner can credit every
 * invoice.paid (and walk back every refund) to the click the account's sign-up was stitched to. Added to the Customer
 * on file; when there is none yet, a Customer is created with it and the buyer's address, and the Checkout names it.
 * Called only for an account with an affiliate kept on it (billing-routes.ts), never for any other.
 */
export async function tagAffiliateCustomer(
  stripe: StripeEnv,
  req: { readonly customerId: string | null; readonly email: string; readonly billingAccountId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; customerId: string } | { ok: false; detail: string }> {
  const tag: Array<readonly [string, string]> = [[`metadata[${OPENPARTNER_USER_KEY}]`, req.billingAccountId]];
  if (req.customerId !== null) {
    const updated = await stripeCall(stripe, `/customers/${encodeURIComponent(req.customerId)}`, { method: 'POST', pairs: tag }, fetchImpl);
    return updated.ok ? { ok: true, customerId: req.customerId } : { ok: false, detail: updated.detail };
  }
  const email = req.email.trim();
  // Nothing stores this Customer until a Checkout completes, so an abandoned Checkout tried again would make another:
  // keyed, Stripe answers the first one for 24 h (review of #2384). The address is in the key because Stripe refuses a
  // key reused with other parameters, as a second owner of the account checking out would send.
  const idempotencyKey = `openpartner-customer:${req.billingAccountId}:${createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 16)}`;
  const created = await stripeCall(stripe, '/customers', { method: 'POST', pairs: [...(email ? [['email', email] as const] : []), ...tag], idempotencyKey }, fetchImpl);
  if (!created.ok) return { ok: false, detail: created.detail };
  return typeof created.body.id === 'string' ? { ok: true, customerId: created.body.id } : { ok: false, detail: 'Stripe returned no customer id' };
}

/**
 * Create a Checkout Session and hand back the URL to send the browser to.
 *
 * A PLAN IS A SUBSCRIPTION AND A TOP-UP IS A ONE-OFF, which is not a detail:
 * a subscription renews, and the renewal invoice is what tells us to grant the
 * next month's credits (`stripe-webhook.ts`). A top-up bought as a subscription
 * would silently re-charge for packs nobody asked for again.
 */
export async function createCheckoutSession(
  stripe: StripeEnv,
  req: CheckoutRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<CheckoutResult> {
  const { purchase } = req;
  const subscription = purchase.kind === 'plan';
  const amount = expectedAmountCents(purchase, req.book ?? null);
  const packCents = Math.round((req.book ? req.book.packUsd : TOPUP_USD_PER_PACK) * 100);

  const pairs: Array<readonly [string, string]> = [
    ['mode', subscription ? 'subscription' : 'payment'],
    ['success_url', req.successUrl],
    ['cancel_url', req.cancelUrl],
    // Stripe's own "which of your records is this" field. Set as well as the
    // metadata so a human reading the Stripe dashboard can see the workspace
    // without opening the metadata panel.
    ['client_reference_id', req.workspaceId],
    ['line_items[0][quantity]', subscription ? '1' : String(purchase.packs)],
    ['line_items[0][price_data][currency]', 'usd'],
    ['line_items[0][price_data][unit_amount]', String(subscription ? amount : packCents)],
    ['line_items[0][price_data][product_data][name]', lineName(purchase)],
  ];
  const customerId = req.customerId ?? null;
  const email = req.customerEmail?.trim() ?? '';
  if (customerId !== null) pairs.push(['customer', customerId]);
  else if (email !== '') pairs.push(['customer_email', email]);
  if (purchase.kind === 'plan') {
    pairs.push(['line_items[0][price_data][recurring][interval]', purchase.interval]);
  } else {
    // A pack keeps its card on the customer on file (or on one created here when there is none yet), as a
    // subscription Checkout does by itself. It was for the auto top-up executor, removed in CVL-388 S30; the
    // Checkout parameters are left unchanged in that removal (no money-path change rides along).
    if (customerId === null) pairs.push(['customer_creation', 'always']);
    pairs.push(['payment_intent_data[setup_future_usage]', 'off_session']);
    // Q43 (owner, 2026-10-14): a one-off makes no invoice unless asked, and the
    // buyer is owed a numbered one. Stripe creates it after the payment
    // succeeds and emails it with the receipt. Its `invoice.paid` is NOT a
    // second payment: the webhook ignores a standalone invoice
    // (`readPaidInvoice`), the completed session is the one that grants.
    // No footer: there is no approved invoice footer copy to put there.
    const credits = (purchase.packs * TOPUP_CREDITS_PER_PACK).toLocaleString('en-US');
    pairs.push(['invoice_creation[enabled]', 'true']);
    pairs.push(['invoice_creation[invoice_data][description]',
      `Convertlyft credits — ${purchase.packs} ${purchase.packs === 1 ? 'pack' : 'packs'} (${credits} credits)`]);
    for (const [k, v] of checkoutMetadata(req)) pairs.push([`invoice_creation[invoice_data][metadata][${k}]`, v]);
    if (req.billingAccountId) pairs.push(['invoice_creation[invoice_data][metadata][cvl_billing_account]', req.billingAccountId]);
  }
  if (req.discount) {
    pairs.push(['discounts[0][coupon]', req.discount.couponId]);
    pairs.push(['expires_at', String(Math.floor(req.discount.expiresAt.getTime() / 1000))]);
    if (req.discount.zeroTotal && subscription) pairs.push(['payment_method_collection', 'if_required']);
  }
  for (const [k, v] of checkoutMetadata(req)) {
    pairs.push([`metadata[${k}]`, v]);
    // ALSO ON THE SUBSCRIPTION, so every future renewal invoice carries the
    // workspace. Without this the second month's `invoice.paid` arrives with
    // nothing on it that names whose credits to grant, and the renewal is
    // silently lost the month after the sale.
    if (subscription) pairs.push([`subscription_data[metadata][${k}]`, v]);
    // AND ON THE PAYMENT INTENT of a one-off, so a refund or a dispute on a top-up
    // (whose charge carries no subscription) still names the workspace (R13 A).
    else pairs.push([`payment_intent_data[metadata][${k}]`, v]);
  }
  // CVL-588 S7: the monthly limit rides on the session only, for the webhook to store; billing_accounts is its one
  // record from then on, so no copy goes on the subscription to go stale.
  if (req.monthlyLimitUsd !== undefined) pairs.push(['metadata[cvl_monthly_limit]', String(req.monthlyLimitUsd)]);

  let response: Response;
  try {
    response = await fetchImpl(`${STRIPE_API}/checkout/sessions`, {
      method: 'POST',
      signal: AbortSignal.timeout(STRIPE_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${stripe.secretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Stripe-Version': STRIPE_API_VERSION,
      },
      body: form(pairs),
    });
  } catch (error) {
    return { ok: false, reason: 'stripe_refused', detail: String(error) };
  }

  // CVL-400: the timeout can fire while the body streams; that is the same unanswered call.
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    return { ok: false, reason: 'stripe_refused', detail: String(error) };
  }
  if (!response.ok) {
    // The status and Stripe's own message, and nothing else. The request body
    // carried the bearer token; echoing it back would publish the key.
    return { ok: false, reason: 'stripe_refused', detail: `${response.status} ${text.slice(0, 300)}` };
  }

  let parsed: { id?: unknown; url?: unknown };
  try {
    parsed = JSON.parse(text) as { id?: unknown; url?: unknown };
  } catch {
    return { ok: false, reason: 'no_url', detail: 'the answer was not JSON' };
  }
  const id = typeof parsed.id === 'string' ? parsed.id : null;
  const url = typeof parsed.url === 'string' ? parsed.url : null;
  if (id === null || url === null) {
    return { ok: false, reason: 'no_url', detail: 'the session came back without an id or a url' };
  }
  return { ok: true, id, url };
}

/* ------------------------------------------------------------------------- *
 * The billing portal — Stripe's own page for invoices, the card and cancelling.
 * ------------------------------------------------------------------------- */

export interface PortalRequest {
  /** The `cus_…` the first completed Checkout handed back (0148). */
  readonly customerId: string;
  /** Where Stripe sends the owner when they press "Return". The room. */
  readonly returnUrl: string;
}

export type PortalResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: 'stripe_refused' | 'no_url'; readonly detail: string };

/**
 * One request, one URL. The portal's features (invoice history, updating the
 * card, cancelling at period end) are the account's default configuration on
 * Stripe's side, not something this call chooses — so what the owner can do
 * on that page is decided once, in Stripe, and not re-argued per request.
 */
export async function createPortalSession(
  stripe: StripeEnv,
  req: PortalRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<PortalResult> {
  let response: Response;
  try {
    response = await fetchImpl(`${STRIPE_API}/billing_portal/sessions`, {
      method: 'POST',
      signal: AbortSignal.timeout(STRIPE_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${stripe.secretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Stripe-Version': STRIPE_API_VERSION,
      },
      body: form([
        ['customer', req.customerId],
        ['return_url', req.returnUrl],
      ]),
    });
  } catch (error) {
    return { ok: false, reason: 'stripe_refused', detail: String(error) };
  }
  // CVL-400: the timeout can fire while the body streams; that is the same unanswered call.
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    return { ok: false, reason: 'stripe_refused', detail: String(error) };
  }
  if (!response.ok) {
    return { ok: false, reason: 'stripe_refused', detail: `${response.status} ${text.slice(0, 300)}` };
  }
  let parsed: { url?: unknown };
  try {
    parsed = JSON.parse(text) as { url?: unknown };
  } catch {
    return { ok: false, reason: 'no_url', detail: 'the answer was not JSON' };
  }
  return typeof parsed.url === 'string'
    ? { ok: true, url: parsed.url }
    : { ok: false, reason: 'no_url', detail: 'the portal session came back without a url' };
}

/* ------------------------------------------------------------------------- *
 * Changing the plan on file — the one subscription, re-priced
 * ------------------------------------------------------------------------- */

export interface ActiveSubscription {
  readonly id: string;
  /** The single subscription item; the price on it is what a change replaces. */
  readonly itemId: string;
  readonly plan: SoldPlanId;
  readonly interval: PlanInterval;
  /** 0268: the Scale step on the subscription; null on every other tier. */
  readonly visits: number | null;
  /** 0270: the price on the item — what a downgrade schedule's current phase keeps. */
  readonly priceId: string | null;
  /** 0270: when the paid period ends (`items.data[0].current_period_end`, or the older top-level field). */
  readonly periodEnd: Date | null;
  /** 0270: Stripe will end it at `periodEnd`. */
  readonly cancelAtPeriodEnd: boolean;
  /**
   * CVL-589: the `referral_code` the subscription carries (written from the account's stored code by Checkout or a
   * plan change, plan-metadata.ts), for a writer that has the subscription but not the account: an admin move.
   */
  readonly referralCode?: string | null;
  /** 0270: the subscription schedule attached, if a downgrade is pending. */
  readonly scheduleId: string | null;
}

/** The period end on a subscription object: on the item on current API versions, top-level before 2025-03-31. */
export function subscriptionPeriodEnd(o: Record<string, unknown>): Date | null {
  const item = (o.items as { data?: Array<{ current_period_end?: unknown }> } | undefined)?.data?.[0];
  const raw = item?.current_period_end ?? o.current_period_end;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? new Date(raw * 1000) : null;
}

export type ActiveSubscriptionResult =
  | { readonly ok: true; readonly subscription: ActiveSubscription | null }
  | { readonly ok: false; readonly reason: 'stripe_refused'; readonly detail: string; readonly status?: number; readonly code?: string };

/**
 * One Stripe call: the answer body as JSON, or a refusal carrying the status
 * and Stripe's own `error.message` — never the request, which carried the key.
 */
export async function stripeCall(
  stripe: StripeEnv,
  path: string,
  init: { method: 'GET' } | { method: 'DELETE' } | { method: 'POST'; pairs: ReadonlyArray<readonly [string, string]>; idempotencyKey?: string },
  fetchImpl: typeof fetch,
): Promise<
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; reason: 'stripe_refused'; detail: string; status?: number; code?: string }
> {
  let response: Response;
  try {
    response = await fetchImpl(`${STRIPE_API}${path}`, {
      method: init.method,
      signal: AbortSignal.timeout(STRIPE_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${stripe.secretKey}`,
        'Stripe-Version': STRIPE_API_VERSION,
        ...(init.method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        // Stripe replays the first answer for a repeated key: the one guard
        // that makes a retried POST safe.
        ...(init.method === 'POST' && init.idempotencyKey ? { 'Idempotency-Key': init.idempotencyKey } : {}),
      },
      ...(init.method === 'POST' ? { body: form(init.pairs) } : {}),
    });
  } catch (error) {
    return { ok: false, reason: 'stripe_refused', detail: String(error) };
  }
  // CVL-400: the timeout can fire while the body streams; that is the same unanswered call.
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    return { ok: false, reason: 'stripe_refused', detail: String(error) };
  }
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const error = parsed?.error as { message?: unknown; code?: unknown } | undefined;
    const said = typeof error?.message === 'string' ? error.message : text.slice(0, 300);
    // CVL-400: the HTTP status and Stripe's error code ride along, so a caller can tell Stripe's
    // definite answer (a 4xx; `resource_missing` = no such object) from no answer.
    return { ok: false, reason: 'stripe_refused', detail: `${response.status} ${said}`, status: response.status, ...(typeof error?.code === 'string' ? { code: error.code } : {}) };
  }
  if (parsed === null) return { ok: false, reason: 'stripe_refused', detail: 'the answer was not JSON' };
  return { ok: true, body: parsed };
}

/**
 * The subscription's tier and interval, read from OUR metadata (put there by
 * `createCheckoutSession` on `subscription_data` and kept current by
 * `changeSubscriptionPlan`). Null when it is not one of ours — a subscription
 * naming no tier we sell is not something this product can change.
 */
export function readSubscription(object: unknown): ActiveSubscription | null {
  if (object === null || typeof object !== 'object') return null;
  const o = object as Record<string, unknown>;
  const item = (o.items as { data?: Array<{ id?: unknown; price?: { id?: unknown } }> } | undefined)?.data?.[0];
  const metadata = (o.metadata ?? {}) as Record<string, unknown>;
  const plan = metadata.cvl_plan;
  const interval = metadata.cvl_interval ?? 'month';
  if (typeof o.id !== 'string' || typeof item?.id !== 'string') return null;
  if (!isSoldPlanId(plan) || !isPlanInterval(interval)) return null;
  const visits = readStep(plan, metadata.cvl_visits);
  if (visits === undefined) return null;
  return {
    id: o.id,
    itemId: item.id,
    plan,
    interval,
    visits,
    priceId: typeof item.price?.id === 'string' ? item.price.id : null,
    periodEnd: subscriptionPeriodEnd(o),
    cancelAtPeriodEnd: o.cancel_at_period_end === true,
    scheduleId: typeof o.schedule === 'string' ? o.schedule : null,
    referralCode: typeof metadata.referral_code === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(metadata.referral_code) ? metadata.referral_code : null,
  };
}

/** The customer's one active subscription, or null when there is none. */
export async function getActiveSubscription(
  stripe: StripeEnv,
  customerId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ActiveSubscriptionResult> {
  const q = new URLSearchParams({ customer: customerId, status: 'active', limit: '1' });
  const answer = await stripeCall(stripe, `/subscriptions?${q.toString()}`, { method: 'GET' }, fetchImpl);
  if (!answer.ok) return answer;
  const first = (answer.body.data as unknown[] | undefined)?.[0];
  return { ok: true, subscription: readSubscription(first) };
}
