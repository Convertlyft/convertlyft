import type http from 'node:http';
import type { BillingRouteDeps } from './billing-routes.ts';
import { expectedAmountCents, type Purchase, readPurchase } from './stripe-client.ts';
import { ensureStripeCoupon } from './stripe-coupon.ts';
import type { StripeEnv } from './stripe-env.ts';
import { billedByShopify, getWorkspacePlan } from '../../../packages/db/src/workspace-plan.ts';
import { REVERSE_TRIAL_REASON } from '../../../apps/web/reoffer-sql.mjs';
import {
  type PromoOffer,
  type PromoRefusal,
  accountOfWorkspace,
  accountPromotions,
  discountCents,
  promoAttemptOver,
  recordStripeCoupon,
  redeemPromo,
  releaseReservation,
  reserveCheckoutDiscount,
  stripeCouponIdFor,
  validatePromo,
} from '../../../packages/db/src/promo.ts';

/**
 * PROMO CODES, THE CUSTOMER DOORS (admin module A3; decisions §6.2, Q5, R6).
 *
 *   POST /connect/billing/promo  {ws, code, apply?}            owner -> check or redeem
 *   POST /connect/billing/promo  {ws, code, plan, interval}    owner -> checkout pre-validation
 *   GET  /connect/billing/promos?ws=…                          owner -> the Promotions list
 *
 * ONE VALIDATOR (`validatePromo`) behind all three entry points: this route
 * (Billing "Redeem code" and the checkout field), the sign-up callback for a
 * `?promo=` link (staging gate), and `POST /connect/billing/checkout`, which
 * reserves a discount through `prepareCheckoutDiscount` below.
 *
 * The POST is the Owner's alone (2026-10-16); the list is a read, at the
 * Billing right. The role check first. Every attempt
 * counts against a DB-backed hourly limit per person, so a vanity code cannot
 * be guessed here.
 */

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * The offer on the wire, snake_case like the rest of the billing payload. CVL-448 (a): credits are a hidden
 * cost meter, so the credit-named fields keep their names and are always null.
 */
export function rawOffer(o: PromoOffer) {
  return {
    code: o.code, kind: o.kind, credits: null, trial_plan: o.trialPlan, trial_days: o.trialDays,
    trial_credits: null, percent_off: o.percentOff, duration: o.duration, duration_months: o.durationMonths,
    expires_at: o.expiresAt,
  };
}

const REFUSAL_STATUS: Partial<Record<PromoRefusal, number>> = { bad_code: 400, not_found: 404, no_account: 404 };
const refuse = (res: http.ServerResponse, reason: PromoRefusal) => json(res, REFUSAL_STATUS[reason] ?? 409, { error: reason });

export async function handlePromoRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: BillingRouteDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';

  if (url.pathname === '/connect/billing/promos' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    const authz = await deps.requireRole(req, ws, 'billing');
    if (!authz.ok) {
      json(res, authz.status, { error: authz.error });
      return true;
    }
    const acct = await accountOfWorkspace(deps.store, ws);
    const plan = await getWorkspacePlan(deps.store, ws);
    const list = acct === null ? [] : await accountPromotions(deps.store, acct);
    // CVL-640: whether the open override is the reverse trial a new direct account started (not a re-offer, a code's
    // trial or a comp), for the app's welcome note.
    const reverseTrial = plan.override !== null && (await deps.store.query(
      'SELECT 1 FROM plan_overrides WHERE id = $1::uuid AND reason = $2', [plan.override.id, REVERSE_TRIAL_REASON])).length > 0;
    json(res, 200, {
      promotions: list.map((p) => ({
        // CVL-448 (a): no credit figure reaches the owner; the field stays, always null.
        code: p.code, kind: p.kind, status: p.status, redeemed_at: p.redeemedAt, credits: null,
        trial_plan: p.trialPlan, trial_ends_at: p.trialEndsAt, percent_off: p.percentOff, expires_at: p.expiresAt,
      })),
      override: plan.override === null ? null : {
        plan: plan.override.plan, source: plan.override.source, label: plan.override.label, ends_at: plan.override.endsAt,
        reverse_trial: reverseTrial,
      },
    });
    return true;
  }

  if (url.pathname !== '/connect/billing/promo' || method !== 'POST') return false;
  const body = await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) {
    json(res, 400, { error: 'bad_workspace' });
    return true;
  }
  // The Owner itself: a code lands on the account every site shares (2026-10-16).
  const authz = await deps.requireRole(req, ws, 'owner');
  if (!authz.ok) {
    json(res, authz.status, { error: authz.error });
    return true;
  }
  // Billed through Shopify (App Store rule 1.2.1): no code changes what Shopify bills.
  if (await billedByShopify(deps.store, ws)) {
    json(res, 409, { error: 'billed_by_shopify' });
    return true;
  }
  if (await promoAttemptOver(deps.store, `user:${authz.account.userId}`)) {
    json(res, 429, { error: 'rate_limited' });
    return true;
  }
  const acct = await accountOfWorkspace(deps.store, ws);
  if (acct === null) {
    refuse(res, 'no_account');
    return true;
  }

  // Checkout pre-validation: the code against the plan about to be bought.
  if (body?.plan !== undefined) {
    const check = await validatePromo(deps.store, { code: body?.code, billingAccountId: acct, via: 'checkout' });
    if (!check.ok) {
      refuse(res, check.reason);
      return true;
    }
    const purchase = readPurchase({ kind: 'plan', plan: body.plan, interval: body?.interval ?? 'month' });
    if (purchase === null) {
      json(res, 400, { error: 'bad_purchase' });
      return true;
    }
    const price = expectedAmountCents(purchase);
    const off = discountCents(price, check.offer.percentOff!);
    json(res, 200, {
      ok: true, offer: rawOffer(check.offer), paid_plans_open: deps.paidPlansOpen,
      price_cents: price, discount_cents: off, total_cents: price - off,
    });
    return true;
  }

  if (body?.apply !== true) {
    const check = await validatePromo(deps.store, { code: body?.code, billingAccountId: acct, via: 'billing' });
    if (!check.ok) refuse(res, check.reason);
    else json(res, 200, { ok: true, offer: rawOffer(check.offer), paid_plans_open: deps.paidPlansOpen });
    return true;
  }

  const done = await redeemPromo(deps.store, { code: body?.code, billingAccountId: acct, via: 'billing', actorUserId: authz.account.userId });
  if (!done.ok) {
    refuse(res, done.reason);
    return true;
  }
  json(res, 200, { ok: true, offer: rawOffer(done.offer), trial_ends_at: done.trialEndsAt });
  return true;
}

export type CheckoutDiscount =
  | { ok: true; discount: { couponId: string; redemptionId: string; zeroTotal: boolean; expiresAt: Date; promoId: string } | null }
  | { ok: false; status: number; error: string };

/**
 * For `POST /connect/billing/checkout {…, promo}`: validate, reserve (1 h, the
 * session's own expiry) and make sure the promo's ONE Stripe coupon exists.
 * A plan purchase only: discount codes take money off a plan, never a pack.
 */
export async function prepareCheckoutDiscount(
  deps: { store: BillingRouteDeps['store']; fetchImpl: typeof fetch },
  stripe: StripeEnv,
  input: { ws: string; code: unknown; purchase: Purchase; actorUserId: string },
): Promise<CheckoutDiscount> {
  if (input.code === undefined || input.code === null || input.code === '') return { ok: true, discount: null };
  if (input.purchase.kind !== 'plan') return { ok: false, status: 400, error: 'promo_plans_only' };
  if (await promoAttemptOver(deps.store, `user:${input.actorUserId}`)) return { ok: false, status: 429, error: 'rate_limited' };
  const acct = await accountOfWorkspace(deps.store, input.ws);
  if (acct === null) return { ok: false, status: 404, error: 'no_account' };
  const held = await reserveCheckoutDiscount(deps.store, { code: input.code, billingAccountId: acct, actorUserId: input.actorUserId });
  if (!held.ok) return { ok: false, status: REFUSAL_STATUS[held.reason] ?? 409, error: held.reason };
  const { promo } = held;
  const coupon = await ensureStripeCoupon(
    stripe,
    { id: promo.stripeCouponId ?? stripeCouponIdFor(promo.id), percentOff: promo.percentOff!, duration: promo.duration!, durationMonths: promo.durationMonths, name: promo.code },
    deps.fetchImpl,
  );
  if (!coupon.ok) {
    await releaseReservation(deps.store, held.redemptionId);
    return { ok: false, status: 502, error: 'checkout_failed' };
  }
  if (promo.stripeCouponId === null) await recordStripeCoupon(deps.store, promo.id, coupon.id);
  return {
    ok: true,
    discount: { couponId: coupon.id, redemptionId: held.redemptionId, zeroTotal: promo.percentOff === 100, expiresAt: held.expiresAt, promoId: promo.id },
  };
}
