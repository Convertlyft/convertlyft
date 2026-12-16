// The Billing room's logic — pure, no fetch, no JSX, so every sentence and
// every verdict is vitest-seamed (apps/web/tests/billing-logic.test.ts) and the
// component stays mechanical. Same convention as `api-access-logic.js`.
//
// EVERY FIGURE IS DERIVED FROM `/connect/billing`. Nothing about a tier, a
// price or a bundle is written down here — `billing-payload.ts` sends the whole
// §11.3 table and the whole §9 price list precisely so the room cannot hold a
// second copy that nothing compares to the first. What this file adds is the
// READING of those numbers, and the one sentence that says why a figure is
// missing when it is. CVL-448 (a): credits are a hidden cost meter, so nothing
// here reads or names them.

// `fmtDay` lives in usage-logic.js beside the grace banner QuotaBanner draws, so the dashboard's first
// load takes neither this file nor plans-logic.js for one sentence (CVL-693, scripts/ci/bundle-budget.mjs).
import { fmtDay } from './usage-logic';
import { BILLED_BY_SHOPIFY } from './promo-logic.js';

export { fmtDay };

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** `1,500`. Never called on a null — the callers branch first. */
export const num = (v) => Number(v).toLocaleString('en-US');

/**
 * `$19` / `$4.50`. Cents are shown only when there are cents: a plan billed at
 * a round number reads as a price, and `$19.00` reads as a form field.
 */
export function money(m) {
  if (!m || !isNum(m.amount)) return null;
  const whole = Number.isInteger(m.amount);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: m.currency || 'USD',
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(m.amount);
}

/* ------------------------------------------------------------------------- *
 * The plan, and the tiers
 * ------------------------------------------------------------------------- */

/**
 * Said when `plan` is null, and it NEVER names a tier. Guessing "you're on
 * Free" is exactly the inference that turns a missing row into a billing
 * dispute — the server sends null because nobody has said which plan it is.
 */
export const PLAN_MISSING =
  'No plan is on file for this site yet, so there is nothing here to read. ' +
  'Choosing one below is what puts a plan on it.';

/**
 * EARLY ACCESS (MVP launch D7). The payload carries `early_access: true` while
 * paid plans are not open, and the room then says this one line and offers
 * nothing to buy. It promises only what the owner has decided: notice before
 * it changes. No date and no price are in it, because none has been set.
 */
export const EARLY_ACCESS_LINE =
  'Early access — everything is free for now. We will tell you before that changes.';

/** The Plan card's opening sentence, or null when the plan's own figures are
 *  all there is to say. */
export function planHeadline(data) {
  if (data?.early_access === true) return EARLY_ACCESS_LINE;
  return data?.plan ? null : PLAN_MISSING;
}

/** "6 months of events kept" — EVENTS, never recordings, and pluralised. */
export function historyLine(months) {
  if (!isNum(months)) return 'event history not published';
  return `${num(months)} ${months === 1 ? 'month' : 'months'} of events kept`;
}

/** The replay promise, or the plain absence of one. Never "0 days". */
export function replayLine(days) {
  return isNum(days) && days > 0 ? `${num(days)} days of replay` : 'no recordings';
}

/** "$49 a month", and "Free" for the tier that costs nothing. */
export function priceMonthlyLine(m) {
  const s = money(m);
  if (s === null) return 'price not published';
  return m.amount === 0 ? 'Free' : `${s} a month`;
}

/** `$490 a year` — ten months, the "2 months free" the pricing page sells. */
export function priceYearlyLine(m) {
  const s = money(m);
  if (s === null) return 'price not published';
  return m.amount === 0 ? 'Free' : `${s} a year`;
}

/** The tier's price for the interval the owner has chosen, saying what the
 *  year saves so the toggle's claim and the row's figure never disagree. */
export function tierPriceLine(tier, interval) {
  if (interval !== 'year') return priceMonthlyLine(tier?.price);
  const year = priceYearlyLine(tier?.price_yearly);
  return year === 'Free' || year === 'price not published' ? year : `${year} · 2 months free`;
}

/**
 * Whether a BUTTON may be offered for a tier.
 *
 * THE SERVER'S ANSWER IS NEVER RE-DERIVED — `purchasable` already encodes both
 * "free has nothing to buy" and buying the tier you are already on.
 * The only thing added here is the deployment fact, which is not per-tier.
 */
export function canBuy(tier, paymentConnected) {
  return Boolean(tier?.purchasable) && paymentConnected === true;
}

/** Why a button is absent, for the one place that has to say it out loud. */
export function whyNoButton(tier, paymentConnected) {
  if (tier?.current) return 'This is the plan already on file for this site.';
  if (!tier?.purchasable) return 'There is nothing to buy on this plan step.';
  if (!paymentConnected) return 'Card payments are not switched on yet.';
  return null;
}

/**
 * OWNER-ONLY MONEY ACTIONS (owner decision 2026-10-16). The plan, the card, the
 * pool and the ceiling belong to the owner's account, shared by all their sites,
 * so buying, changing, the Stripe page, the ceiling and codes are the Owner's.
 * The meter says `may_change: false` to a seat that may only read; absent means
 * an older server, which still refuses that seat on its own.
 */
export const mayChange = (data) => data?.may_change !== false;

export const OWNER_ONLY_LINE =
  "Only the owner can change billing. You can see this site's usage and spend.";

/* ------------------------------------------------------------------------- *
 * Checkout
 * ------------------------------------------------------------------------- */

/** The purchase `readPurchase` accepts from this room. A Scale purchase names its step (`visits`). */
export const planPurchase = (plan, interval = 'month', visits) =>
  visits == null ? { kind: 'plan', plan, interval } : { kind: 'plan', plan, interval, visits };

/**
 * What came back on the redirect. Stripe substitutes `{CHECKOUT_SESSION_ID}`
 * itself, so a `done` with no session id is a URL somebody typed rather than a
 * payment — and it must not be congratulated.
 */
export function checkoutOutcome(params) {
  const state = params?.checkout;
  if (state === 'cancelled') return { kind: 'cancelled', line: 'That purchase was cancelled. Nothing was charged.' };
  if (state !== 'done') return null;
  // `checkout_session`, NOT `session`. The hash's `session` is the OAuth token
  // `internals/auth.js` reads off the raw hash once and then cleans away, so a
  // Stripe id parked there would be handed to the sign-in gate as a credential.
  if (!params?.checkout_session) return { kind: 'unknown', line: 'A purchase came back with nothing for us to check. Nothing is confirmed here.' };
  return {
    kind: 'done',
    session: params.checkout_session,
    // THE PLAN IS WRITTEN BY THE WEBHOOK, not by this redirect. Saying "paid"
    // here would be claiming an outcome the room has not read — the plan card
    // above is what confirms it, once Stripe has called back.
    line: 'Payment went through. The plan above updates as soon as Stripe confirms it.',
  };
}

/** Refusals `/connect/billing/checkout` can answer with, in the room's words. */
/** An account installed from the Shopify App Store is billed through Shopify, never Stripe (App Store rule 1.2.1). */
export { BILLED_BY_SHOPIFY };

export const CHECKOUT_REFUSALS = {
  billed_by_shopify: BILLED_BY_SHOPIFY,
  payment_not_configured: 'Card payments are not switched on yet, so there is nothing to press.',
  bad_purchase: 'That is not something we sell.',
  bad_workspace: 'That site is not one this account can buy for.',
  checkout_failed: 'The payment page could not be opened. Nothing was charged.',
  forbidden: 'Only the owner of this site can buy for it.',
  // A tier while one is on file is a change, not a second subscription.
  plan_on_file: 'A plan is already on file for this site. Upgrade or switch it from the plans table instead of buying a second one.',
  // Early access: the server refuses before Stripe is asked for anything.
  paid_plans_not_open: 'Paid plans are not open yet. Everything is free for now, and nothing was charged.',
  // Admin A4 (R7 D): the prices changed while this page was open. The room re-reads before saying so.
  price_changed: 'The prices changed since this page loaded. It now shows the current ones; nothing was charged. Press again to continue.',
  not_in_price_book: 'That plan is not in the price list this account is on. Nothing was charged.',
};

// CVL-588 S7: a monthly-limit refusal says the route's own sentence (the glossary's, or capRefusal's).
const limitReason = (body) => (['limit_required', 'bad_cap'].includes(body?.error) && typeof body?.reason === 'string' ? body.reason : null);

export const checkoutRefusal = (body) =>
  limitReason(body) ?? CHECKOUT_REFUSALS[body?.error] ?? 'The purchase could not be started. Nothing was charged.';

/** Refusals `/connect/billing/portal` can answer with, in the room's words. */
export const PORTAL_REFUSALS = {
  billed_by_shopify: BILLED_BY_SHOPIFY,
  no_customer: 'No payment has completed for this site yet, so Stripe has no billing page to open.',
  payment_not_configured: CHECKOUT_REFUSALS.payment_not_configured,
  forbidden: 'Only the owner of this site can open its billing.',
  portal_failed: 'Stripe’s billing page could not be opened. Nothing was changed.',
};

export const portalRefusal = (body) =>
  PORTAL_REFUSALS[body?.error] ?? 'Stripe’s billing page could not be opened. Nothing was changed.';

/* ------------------------------------------------------------------------- *
 * Changing the plan on file
 * ------------------------------------------------------------------------- */

/** While a change is scheduled no row can be pressed: Stripe will not re-price a subscription a schedule manages. */
export const CHANGE_SCHEDULED_LINE =
  'A change is already scheduled for this plan. Keep your plan from the plan card first, then choose again.';

/**
 * What a tier row offers, given what is on file. ONE pure decision so the
 * table stays mechanical:
 *
 *   none       nothing to press (Free, or payments off) — `why` says so
 *   buy        no paid plan on file: a Checkout ("Choose")
 *   current    the tier on file at the interval on file
 *   switch     the tier on file at the OTHER interval
 *   upgrade    a dearer tier — the subscription on file is re-priced
 *   downgrade  a cheaper tier — the period-end flow (spec §5.6), pressable
 *   none       while a change is scheduled (`CHANGE_SCHEDULED_LINE`)
 *
 * "On file" means a customer on Stripe AND a paid tier: a workspace whose
 * subscription ended is back on Free with a customer still on file, and for
 * it every paid tier is a Choose again.
 *
 * EARLY ACCESS comes first and offers nothing to press on any row: a paid tier
 * is not open yet, and the tier on file cannot be switched either, because
 * `/connect/billing/change` refuses while the free period runs.
 */
export function tierAction(tier, payment, plan, interval, earlyAccess = false) {
  if (earlyAccess === true) {
    if (tier?.current) return { kind: 'current', why: 'This is the plan already on file for this site.' };
    return { kind: 'none', why: tier?.price?.amount > 0 ? 'Not open yet.' : 'There is nothing to buy on this plan step.' };
  }
  if (payment?.connected !== true) {
    if (!tier?.purchasable && !tier?.current) return { kind: 'none', why: 'There is nothing to buy on this plan step.' };
    return { kind: 'none', why: 'Card payments are not switched on yet.' };
  }
  const onFile = payment.customer_on_file === true && isNum(plan?.price?.amount) && plan.price.amount > 0 ? plan : null;
  const current = { kind: 'current', why: 'This is the plan already on file for this site.' };
  if (onFile === null) {
    if (tier?.current) return current;
    return tier?.purchasable ? { kind: 'buy', label: 'Choose' } : { kind: 'none', why: 'There is nothing to buy on this plan step.' };
  }
  // Something is scheduled: the row on file stays "current", every other row waits for Keep.
  if (onFile.pending || onFile.ends_on) return tier?.current ? current : { kind: 'none', why: CHANGE_SCHEDULED_LINE };
  if (tier.key === onFile.key) {
    if (onFile.interval && interval !== onFile.interval) {
      return { kind: 'switch', label: interval === 'year' ? 'Switch to yearly' : 'Switch to monthly' };
    }
    return current;
  }
  // A tier not sold (the legacy row on file) is never a target.
  if (tier.legacy) return { kind: 'none', why: 'There is nothing to buy on this plan step.' };
  if (tier.price?.amount > onFile.price.amount) return { kind: 'upgrade', label: 'Upgrade' };
  // Free included: cancelling at the period end is the downgrade to Free.
  return { kind: 'downgrade', label: 'Downgrade' };
}

/** Refusals `/connect/billing/change` can answer with, in the room's words. */
export const CHANGE_REFUSALS = {
  billed_by_shopify: BILLED_BY_SHOPIFY,
  no_customer: PORTAL_REFUSALS.no_customer,
  no_subscription: 'Stripe has no active subscription for this site, so there is nothing to change. Choose a plan instead.',
  same_plan: 'That is the plan already on file, at the same billing period.',
  downgrade: 'A cheaper plan is a downgrade: it takes effect at the end of the paid period, not now. Use Downgrade on the plan card.',
  change_failed: 'Stripe could not make the change. Nothing was changed.',
  // CVL-400 row 11: one change at a time; a lost answer is checked with Stripe before anything else.
  change_in_flight: 'A plan change is already going through. Wait a moment, then reload.',
  change_unconfirmed: "We couldn't confirm your last plan change with Stripe yet; we're on it. Nothing needs pressing again.",
  previous_change_reconciled: 'An earlier change has just been checked with Stripe and settled. Reload to see the plan on file, then choose again.',
  cancel_pending: 'Your plan is set to end. Resume it first, then change plans.',
  forbidden: 'Only the owner of this site can change its plan.',
  payment_not_configured: CHECKOUT_REFUSALS.payment_not_configured,
  bad_purchase: CHECKOUT_REFUSALS.bad_purchase,
  bad_workspace: CHECKOUT_REFUSALS.bad_workspace,
  paid_plans_not_open: CHECKOUT_REFUSALS.paid_plans_not_open,
};

/** Stripe's own sentence (a declined card, most often) rides behind ours when
 *  the route relayed one; the status number in front of it is not for people. */
export const changeRefusal = (body) => {
  const limit = limitReason(body);
  if (limit) return limit;
  const ends = body?.error === 'cancel_pending' && typeof body?.period_end === 'string' ? new Date(body.period_end) : null;
  const base = ends && !Number.isNaN(ends.getTime())
    ? `Your plan ends on ${ends.toISOString().slice(0, 10)}. Resume it first, then change plans.`
    : CHANGE_REFUSALS[body?.error] ?? 'The plan was not changed. Try again.';
  // Only when a downgrade really is on file (the route reads it).
  if (body?.error === 'change_unconfirmed' && body?.pending_kept === true) return `${base} Your scheduled downgrade is kept on file.`;
  const said = typeof body?.detail === 'string' ? body.detail.replace(/^\d{3}\s*/, '').trim() : '';
  return body?.error === 'change_failed' && said ? `${base} Stripe said: ${said}` : base;
};

/** After Stripe accepts a change: the tier lands through the webhook, so the
 *  room re-reads the meter and says so, never "done" off the press. */
export const CHANGE_PENDING_LINE =
  'Stripe accepted the change. The plan updates here as soon as Stripe confirms it — usually a few seconds.';
export const CHANGE_UNCONFIRMED_LINE =
  'Stripe accepted the change but it has not shown up here yet. Reload in a minute; nothing needs pressing again.';
export function changeLandedLine(plan) {
  const billed = plan?.interval === 'year' ? 'yearly' : 'monthly';
  // CVL-448: credits are a hidden meter; nothing here talks about them.
  return `${plan?.name ?? 'The new plan'} is now on file, billed ${billed}.`;
}
