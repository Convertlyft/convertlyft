import { clientStore } from './admin-credits.mjs';
import { audit, inTransaction } from './admin-store.mjs';


/**
 * Admin module A3 — tab 10 (Promo codes) and the account's plan actions
 * (Comp plan, End override, Change paid plan). Decisions §1.2, §6.2, §6.3;
 * Q4, R6, R11, R12.
 *
 * The record logic is `packages/db/src/{promo,promo-admin,plan-overrides}.ts`,
 * vendored to `staging/vendor/db/` by scripts/build-staging.mjs; the paid-plan
 * change reuses connect-server's own Stripe calls and early-access switch
 * (vendored to `staging/vendor/connect/lib/`). This file checks requests,
 * runs them as cvl_admin and writes the audit row in the same transaction.
 *
 * GUARDS (decisions §1.2): create / deactivate / duplicate take a tick
 * (`confirm: true`) and are audited; a DISCOUNT code is parked behind a TOTP
 * step-up (it takes money off a price). Comp plan and End override preview
 * first (BEGIN … ROLLBACK) and run after step-up, like A2's credit actions.
 * Change paid plan is refused with its reason while PAID_PLANS_OPEN is false
 * or there is no subscription. Clear plan-change hold (CVL-448) previews the
 * held marker and clears exactly that one after step-up, through
 * admin_private.clear_plan_change_hold (0457): cvl_admin writes no marker column.
 */

let dbOverride = null;
let connectOverride = null;
let dbLib = null;
let connectLib = null;

/** Test seam: { promo, promoAdmin, planOverrides } source modules; null restores. */
export function setPromoAdminForTesting(injected) {
  dbOverride = injected;
}
/** Test seam: { PAID_PLANS_OPEN, stripeEnv, getActiveSubscription, planChangeVerdict, changeSubscriptionPlan, fetchImpl? }. */
export function setPaidPlanRuntimeForTesting(injected) {
  connectOverride = injected;
}

export async function promoLibs() {
  if (dbOverride) return dbOverride;
  if (!dbLib) {
    const [promo, promoAdmin, planOverrides] = await Promise.all([
      import('../../vendor/db/promo.mjs'),
      import('../../vendor/db/promo-admin.mjs'),
      import('../../vendor/db/plan-overrides.mjs'),
    ]);
    dbLib = { promo, promoAdmin, planOverrides };
  }
  return dbLib;
}

async function paidPlanRuntime() {
  if (connectOverride) return connectOverride;
  if (!connectLib) {
    // planChangeVerdict / changeSubscriptionPlan moved to stripe-subscription.ts (0270); vendored since A4.
    const [early, client, env, subscription] = await Promise.all([
      import('../../vendor/connect/lib/early-access.mjs'),
      import('../../vendor/connect/lib/stripe-client.mjs'),
      import('../../vendor/connect/lib/stripe-env.mjs'),
      import('../../vendor/connect/lib/stripe-subscription.mjs'),
    ]);
    connectLib = {
      PAID_PLANS_OPEN: early.PAID_PLANS_OPEN,
      stripeEnv: env.stripeEnv,
      getActiveSubscription: client.getActiveSubscription,
      planChangeVerdict: subscription.planChangeVerdict,
      changeSubscriptionPlan: subscription.changeSubscriptionPlan,
    };
  }
  return connectLib;
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The list's status chip: what a person can do with the code right now. */
export function promoStatus(p, now = Date.now()) {
  if (!p.active) return 'inactive';
  if (p.expiresAt !== null && Date.parse(p.expiresAt) <= now) return 'expired';
  if (p.maxRedemptions !== null && p.redeemedCount >= p.maxRedemptions) return 'used_up';
  return 'active';
}

const withStatus = (p) => ({ ...p, status: promoStatus(p) });

// --- promo codes ----------------------------------------------------------------

export async function listPromoCodes() {
  const { promoAdmin } = await promoLibs();
  return inTransaction(async (c) => (await promoAdmin.listPromos(clientStore(c))).map(withStatus));
}

export async function promoDetail(id) {
  const { promoAdmin } = await promoLibs();
  return inTransaction(async (c) => {
    const s = clientStore(c);
    const promo = await promoAdmin.getPromo(s, id);
    if (!promo) return null;
    return { promo: withStatus(promo), redemptions: await promoAdmin.promoRedemptions(s, id) };
  });
}

/** Create a checked PromoInput and its audit row in one transaction. */
export async function createPromoAudited(input, ctx, { req, relatedId = null, source = null } = {}) {
  const { promoAdmin } = await promoLibs();
  return inTransaction(async (c) => {
    const made = await promoAdmin.createPromo(clientStore(c), input, ctx.session.actorId);
    if (!made.ok) return made;
    await audit({
      actorId: ctx.session.actorId, actorEmail: ctx.session.email,
      action: source ? 'admin.promo.duplicate' : 'admin.promo.create',
      targetType: 'promo_code', targetId: made.promo.id, relatedId: source ?? relatedId,
      after: { code: made.promo.code, kind: made.promo.kind, vanity: made.promo.vanity, input },
      ip: ctx.ip, userAgent: req?.headers?.['user-agent'] ?? null,
    }, c);
    return made;
  });
}

export async function deactivatePromoAudited(id, ctx, req) {
  const { promoAdmin } = await promoLibs();
  return inTransaction(async (c) => {
    const done = await promoAdmin.deactivatePromo(clientStore(c), id, ctx.session.actorId);
    if (!done) return null;
    await audit({
      actorId: ctx.session.actorId, actorEmail: ctx.session.email, action: 'admin.promo.deactivate',
      targetType: 'promo_code', targetId: id, before: { active: true }, after: { active: false, code: done.code },
      ip: ctx.ip, userAgent: req?.headers?.['user-agent'] ?? null,
    }, c);
    return done;
  });
}

// --- plans ----------------------------------------------------------------------

/**
 * Whether "Change paid plan" can run for this account, and why not. Both
 * reasons are checked without calling Stripe.
 */
export async function paidChangeStatus(state) {
  const rt = await paidPlanRuntime();
  if (!rt.PAID_PLANS_OPEN) return { enabled: false, reason: 'paid_plans_not_open' };
  if (!state?.hasSubscription) return { enabled: false, reason: 'no_subscription' };
  return { enabled: true, reason: null };
}

export async function accountPlanState(acct) {
  const { planOverrides } = await promoLibs();
  const state = await inTransaction((c) => planOverrides.planState(clientStore(c), acct));
  if (!state) return null;
  const { promoAdmin } = await promoLibs();
  return { ...state, paidChange: await paidChangeStatus(state), tiers: promoAdmin.tierOptions(), hold: await planChangeHold(acct) };
}

/**
 * The account's HELD plan change (0447: a change Stripe never confirmed), or null. `to` is what it
 * asked for (a tier as plan/interval/visits, or downgrade / keep / admin-move); `atMs` is the marker's
 * claim time, which the clear names so it can never clear a newer one. `inFlight`: claimed again under
 * 5 minutes ago (a reconcile running now), so it is not cleared yet. `leftOver`: what the automatic
 * Stripe check would have settled and a clear leaves for a human — price-book moves still pending with an
 * `unconfirmed:` note, and the owner's pending downgrade (pending_plan).
 */
export async function planChangeHold(acct) {
  const [row, moves] = await inTransaction(async (c) => [(await c.query(
    `select plan_change_to as "to", (extract(epoch from plan_change_at) * 1000)::bigint::text as at_ms,
            to_char(plan_change_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as at,
            to_char(plan_change_held_since at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as held_since,
            plan_change_at >= now() - make_interval(mins => 5) as in_flight,
            pending_plan, pending_plan_visits
       from billing_accounts where id = $1 and plan_change_held_since is not null and plan_change_at is not null`, [acct])).rows[0],
    (await c.query(
      `select id::text as id, to_plan, to_visits, to_interval from price_book_moves
        where billing_account_id = $1 and status = 'pending' and detail like 'unconfirmed:%' order by created_at`, [acct])).rows]);
  if (!row) return null;
  return {
    to: row.to, at: row.at, atMs: Number(row.at_ms), heldSince: row.held_since, inFlight: row.in_flight === true,
    leftOver: {
      unconfirmedMoves: moves.map((m) => ({ id: m.id, plan: m.to_plan, visits: m.to_visits, interval: m.to_interval })),
      pendingDowngrade: row.pending_plan ? { plan: row.pending_plan, visits: row.pending_plan_visits } : null,
    },
  };
}

/**
 * Clear plan-change hold, after ops checked the subscription in Stripe: the previewed marker (by its
 * claim time) and its admin_audit row commit together. Nothing cleared (settled, reclaimed or newer
 * since the preview): refused, audited, 409 hold_changed.
 */
export async function clearPlanChangeHold(req, ctx, httpReq) {
  const { billingAccountId, reason, atMs, before } = req.input;
  return inTransaction(async (c) => {
    const { rows } = await c.query(
      `select was_to as "to", to_char(was_held_since at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as held_since
         from admin_private.clear_plan_change_hold($1::uuid, $2::bigint)`, [billingAccountId, String(atMs)]);
    const cleared = rows.length > 0;
    await audit({
      actorId: ctx.session.actorId, actorEmail: ctx.session.email, action: 'admin.plan.clear_hold',
      targetType: 'billing_account', targetId: billingAccountId,
      before: cleared ? { to: rows[0].to, at: before.at, heldSince: rows[0].held_since } : before,
      after: cleared ? { hold: null } : { refused: 'hold_changed' },
      reason, outcome: cleared ? 'ok' : 'refused',
      ip: ctx.ip, userAgent: httpReq?.headers?.['user-agent'] ?? null,
    }, c);
    return cleared ? { ok: true, cleared: true } : { ok: false, status: 409, error: 'hold_changed' };
  });
}

/**
 * A plan-action preview request, checked; or { error, field }. `isGivable` is
 * promo-admin's `isGivableTier` (paid, not legacy, from plans.ts): no tier list here.
 */
export function readPlanRequest(body, isGivable, now = new Date()) {
  const b = body && typeof body === 'object' ? body : {};
  if (!['comp', 'end', 'change', 'clear-hold'].includes(b.kind)) return { error: 'bad_kind', field: 'kind' };
  if (typeof b.billing_account_id !== 'string' || !UUID.test(b.billing_account_id)) return { error: 'bad_account', field: 'billing_account_id' };
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (reason.length < 1 || reason.length > 500) return { error: 'reason_required', field: 'reason' };
  if (b.confirm !== true) return { error: 'confirm_required', field: 'confirm' };
  const input = { billingAccountId: b.billing_account_id, reason };
  if (b.kind === 'comp' || b.kind === 'change') {
    if (!isGivable(b.plan)) return { error: 'bad_plan', field: 'plan' };
    input.plan = b.plan;
  }
  if (b.kind === 'comp') {
    input.endsAt = null;
    if (b.ends_on !== undefined && b.ends_on !== null && b.ends_on !== '') {
      if (typeof b.ends_on !== 'string' || !DAY.test(b.ends_on) || Number.isNaN(Date.parse(`${b.ends_on}T00:00:00Z`))) return { error: 'bad_end', field: 'ends_on' };
      input.endsAt = `${b.ends_on}T00:00:00.000Z`;
      if (Date.parse(input.endsAt) <= now.getTime()) return { error: 'bad_end', field: 'ends_on' };
    }
  }
  if (b.kind === 'change') {
    input.interval = b.interval === 'year' ? 'year' : 'month';
  }
  return { ok: true, kind: b.kind, action: `plan.${b.kind}`, input };
}

/** comp / end through the library; `dryRun` true = preview inside a rolled-back savepoint. */
export async function runOverride(store, req, { actorUserId, dryRun }) {
  const { planOverrides } = await promoLibs();
  const i = req.input;
  if (req.kind === 'comp') {
    return planOverrides.compPlan(store, {
      billingAccountId: i.billingAccountId, plan: i.plan, endsAt: i.endsAt === null ? null : new Date(i.endsAt),
      reason: i.reason, actorUserId, dryRun,
    });
  }
  return planOverrides.endOverride(store, { billingAccountId: i.billingAccountId, reason: i.reason, actorUserId, dryRun });
}

/**
 * Change paid plan (R12 B): Stripe re-prices the one subscription; the webhook
 * records the tier, as it does for the customer's own change. Intent row →
 * Stripe call → outcome row (decisions §7, external actions).
 */
export async function changePaidPlan(req, ctx, httpReq) {
  const rt = await paidPlanRuntime();
  const state = await accountPlanState(req.input.billingAccountId);
  if (!state) return { ok: false, status: 404, error: 'unknown_account' };
  if (!state.paidChange.enabled) return { ok: false, status: 409, error: state.paidChange.reason };
  // Never throws out of an admin action (admin-pricing.mjs reads it the same way); Stripe's
  // mode-scoped objects are the backstop: a sandbox key cannot reach a live subscription.
  let stripe = null;
  try {
    stripe = rt.stripeEnv(process.env);
  } catch {
    stripe = null;
  }
  if (!stripe) return { ok: false, status: 503, error: 'payment_not_configured' };
  const ua = httpReq?.headers?.['user-agent'] ?? null;
  const base = { actorId: ctx.session.actorId, actorEmail: ctx.session.email, action: 'admin.plan.change', targetType: 'billing_account', targetId: req.input.billingAccountId, reason: req.input.reason, ip: ctx.ip, userAgent: ua };
  const intentId = await audit({ ...base, outcome: 'intent', before: { paidPlan: state.paidPlan, interval: state.interval }, after: { plan: req.input.plan, interval: req.input.interval } });
  const finish = async (outcome, after) => { await audit({ ...base, outcome, relatedId: intentId, after }); };

  const ws = await inTransaction(async (c) => (await c.query(
    `select (array_agg(w.id order by w.id))[1]::text as id, max(a.stripe_customer_id) as cus
       from billing_accounts a left join workspaces w on w.billing_account_id = a.id where a.id = $1`, [req.input.billingAccountId])).rows[0]);
  if (!ws?.id || !ws?.cus) {
    await finish('refused', { refused: 'no_customer' });
    return { ok: false, status: 409, error: 'no_subscription' };
  }
  const fetchImpl = rt.fetchImpl ?? fetch;
  const onFile = await rt.getActiveSubscription(stripe, ws.cus, fetchImpl);
  if (!onFile.ok || onFile.subscription === null) {
    await finish(onFile.ok ? 'refused' : 'failed', { refused: onFile.ok ? 'no_subscription' : 'stripe_refused' });
    return { ok: false, status: onFile.ok ? 409 : 502, error: onFile.ok ? 'no_subscription' : 'stripe_refused' };
  }
  const verdict = rt.planChangeVerdict(onFile.subscription, { plan: req.input.plan, interval: req.input.interval });
  if (verdict !== 'change') {
    await finish('refused', { refused: verdict });
    return { ok: false, status: 409, error: verdict };
  }
  const done = await rt.changeSubscriptionPlan(stripe, {
    subscriptionId: onFile.subscription.id, itemId: onFile.subscription.itemId, plan: req.input.plan,
    interval: req.input.interval, workspaceId: ws.id, actorUserId: null,
    // CVL-589: the affiliate the subscription already carries (plan-metadata.ts), never anything the request carries.
    referralCode: onFile.subscription.referralCode ?? null,
  }, fetchImpl);
  await finish(done.ok ? 'ok' : 'failed', done.ok ? { plan: req.input.plan, interval: req.input.interval } : { refused: 'stripe_refused' });
  return done.ok ? { ok: true, plan: req.input.plan, interval: req.input.interval } : { ok: false, status: 502, error: 'stripe_refused' };
}
