import type http from 'node:http';
import type { BillingRouteDeps } from './billing-routes.ts';
import { canTakePayment } from './stripe-env.ts';
import { getActiveSubscription, readPurchase, type ActiveSubscription } from './stripe-client.ts';
import { definitelyRefused, planChangeVerdict, releaseSchedule, scheduleDowngrade, setCancelAtPeriodEnd, type TierRef } from './stripe-subscription.ts';
import { isPlanInterval, type PlanInterval } from '../../../packages/db/src/plans.ts';
import {
  billedByShopify,
  getStripeCustomer,
  getSubscriptionState,
  getWorkspacePlan,
  recordPlanChangeRequest,
  recordSubscriptionPeriod,
  setPendingChange,
  type PendingChange,
} from '../../../packages/db/src/workspace-plan.ts';
import { carryLimit, enterChange, hold, leaveChange, LostMarker, storeCarriedLimit, type Outcome } from './plan-change-marker.ts';
import { limitForPlan } from './billing-monthly-limit.ts';
import { storedAffiliateCode } from './plan-metadata.ts';

/**
 * DOWNGRADE, CANCEL, KEEP (pricing spec §5.6) — a cheaper tier for the END of
 * the paid period, never now.
 *
 *   POST /connect/billing/downgrade {ws, plan, interval?, visits?, reasons?, note?}
 *        owner -> {ok, pending: {plan, interval, visits, on}}
 *   POST /connect/billing/keep {ws}   owner -> {ok}
 *
 * To Free it asks Stripe to cancel at the period end; to a cheaper paid tier
 * (or a smaller Scale step) it asks Stripe for a subscription schedule whose
 * next phase is that tier (`stripe-subscription.ts`). Either way THE PLAN
 * COLUMN DOES NOT MOVE HERE: what this route writes is the NOTE — the pending
 * tier, the schedule carrying it, the period end — and the survey
 * (`plan_change_requests`). The tier itself lands through the webhook when
 * Stripe reports the phase starting or the subscription ending, re-priced
 * against `plans.ts` like every other tier write. "Keep" releases the schedule
 * or un-cancels, and the note is cleared.
 *
 * ONE PENDING CHANGE AT A TIME: a second request while one is scheduled is a
 * 409 `change_pending` — keep first, then choose again — so two schedules can
 * never stack on one subscription.
 *
 * OWNER-ONLY, role check before the body is read, like every billing write.
 */

const MAX_REASONS = 10;
const MAX_REASON_CHARS = 64;
const MAX_NOTE_CHARS = 500;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** The survey, read at the boundary: a short list of short strings, an optional note. Null = refused. */
export function readSurvey(body: Record<string, unknown> | null): { reasons: string[]; note: string | null } | null {
  const raw = body?.reasons ?? [];
  if (!Array.isArray(raw) || raw.length > MAX_REASONS) return null;
  const reasons: string[] = [];
  for (const r of raw) {
    if (typeof r !== 'string') return null;
    const t = r.trim();
    if (t === '' || t.length > MAX_REASON_CHARS) return null;
    reasons.push(t);
  }
  const note = body?.note ?? null;
  if (note !== null && (typeof note !== 'string' || note.length > MAX_NOTE_CHARS)) return null;
  return { reasons, note: typeof note === 'string' && note.trim() !== '' ? note.trim() : null };
}

/** The target: Free, or a tier readPurchase accepts. The interval, when absent, is decided against what is on file. */
function readTarget(body: Record<string, unknown> | null): { plan: 'free' } | { plan: 'pro' | 'scale'; interval: PlanInterval | null; visits: number | null } | null {
  if (body?.plan === 'free') return { plan: 'free' };
  const interval = body?.interval ?? null;
  if (interval !== null && !isPlanInterval(interval)) return null;
  const purchase = readPurchase({ kind: 'plan', plan: body?.plan, interval: interval ?? 'month', visits: body?.visits });
  if (purchase === null || purchase.kind !== 'plan' || purchase.plan === 'free') return null;
  return { plan: purchase.plan, interval, visits: purchase.visits };
}

const tierOf = (s: ActiveSubscription): TierRef => ({ plan: s.plan, interval: s.interval, visits: s.visits });

export async function handleBillingDowngradeRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: BillingRouteDeps,
): Promise<boolean> {
  const isDowngrade = url.pathname === '/connect/billing/downgrade';
  const isKeep = url.pathname === '/connect/billing/keep';
  if ((!isDowngrade && !isKeep) || (req.method ?? 'GET') !== 'POST') return false;

  const body = await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) {
    json(res, 400, { error: 'bad_workspace' });
    return true;
  }
  // The Owner itself: the plan is the account's, shared by every site (2026-10-16).
  const authz = await deps.requireRole(req, ws, 'owner');
  if (!authz.ok) {
    json(res, authz.status, { error: authz.error });
    return true;
  }
  // Billed through Shopify (App Store rule 1.2.1): Stripe is never asked.
  if (await billedByShopify(deps.store, ws)) {
    json(res, 409, { error: 'billed_by_shopify' });
    return true;
  }
  if (!canTakePayment(deps.stripe)) {
    json(res, 503, { error: 'payment_not_configured' });
    return true;
  }
  const stripe = deps.stripe;
  const actor = authz.account.userId;
  // CVL-400 row 11 (0447): one change to the subscription at a time (plan-change-marker.ts). A change
  // in flight is a 409; one whose answer never came is settled from Stripe first, then this runs.
  let entered: Awaited<ReturnType<typeof enterChange>>;
  try {
    entered = await enterChange(deps, ws, isKeep ? 'keep' : 'downgrade', actor);
  } catch (error) {
    if (!(error instanceof LostMarker)) throw error;
    json(res, 409, { error: 'change_in_flight' });
    return true;
  }
  if (entered.kind === 'busy') {
    json(res, 409, { error: 'change_in_flight' });
    return true;
  }
  if (entered.kind === 'unsettled') {
    json(res, entered.outcome.status, entered.outcome.body);
    return true;
  }
  // A held outcome keeps the marker (reconciled later); everything else leaves it.
  let keepMarker = false;
  const held = (out: Outcome): boolean => {
    keepMarker = true;
    json(res, out.status, out.body);
    return true;
  };
  const at = entered.at;
  try {
    // An earlier change was just settled from Stripe: what is on file moved, so the owner chooses again (as /change).
    if (entered.reconciled !== null && entered.reconciled.outcome !== 'cleared') {
      json(res, 409, { error: 'previous_change_reconciled', outcome: entered.reconciled.outcome, ...(entered.reconciled.pendingRestored === false ? { pending_restored: false } : {}) });
      return true;
    }
    return await underMarker(ws);
  } catch (error) {
    if (!(error instanceof LostMarker)) throw error;
    json(res, 409, { error: 'change_in_flight' });
    return true;
  } finally {
    if (!keepMarker) await leaveChange(deps.store, ws, entered.at);
  }

  async function underMarker(ws: string): Promise<boolean> {

  if (isKeep) {
    const state = await getSubscriptionState(deps.store, ws);
    // Admin A4 (R8 A): a schedule that carries only a price book move is the
    // platform's notice of a new price, not a change the owner asked for:
    // "keep my plan" does not release it.
    const priceMoveOnly = state.scheduleId !== null && !state.pending && !state.cancelAtPeriodEnd
      && (await deps.store.query('SELECT 1 FROM price_book_moves WHERE stripe_schedule_id = $1 AND status = \'pending\'', [state.scheduleId])).length > 0;
    if (priceMoveOnly || (!state.pending && !state.cancelAtPeriodEnd && !state.scheduleId)) {
      json(res, 409, { error: 'nothing_pending' });
      return true;
    }
    if (state.scheduleId !== null) {
      const released = await releaseSchedule(stripe, state.scheduleId, deps.fetchImpl);
      if (!released.ok) {
        // CVL-400: no answer may have released it — HELD (hold()), never reported as a plain failure.
        if (!definitelyRefused(released)) return held(await hold(deps, ws, at, released.detail, 'unknown'));
        json(res, 502, { error: 'keep_failed', detail: released.detail });
        return true;
      }
    }
    if (state.cancelAtPeriodEnd || state.pending?.plan === 'free') {
      // UN-CANCEL THE SUBSCRIPTION ON FILE, BY ID. The "active" lookup leaves
      // out a past-due subscription and one on a tier not sold; the one on
      // file is still the one being kept. Nothing is cleared until Stripe
      // answered — a 200 that left Stripe set to end the plan would be a lie.
      let subId = state.subscriptionId;
      if (subId === null) {
        const customer = await getStripeCustomer(deps.store, ws);
        const onFile = customer === null ? null : await getActiveSubscription(stripe, customer, deps.fetchImpl);
        if (onFile !== null && !onFile.ok) {
          json(res, 502, { error: 'keep_failed', detail: onFile.detail });
          return true;
        }
        subId = onFile?.subscription?.id ?? null;
      }
      if (subId === null) {
        json(res, 502, { error: 'keep_failed', detail: 'no subscription on file to keep' });
        return true;
      }
      const kept = await setCancelAtPeriodEnd(stripe, subId, false, deps.fetchImpl);
      if (!kept.ok) {
        if (!definitelyRefused(kept)) return held(await hold(deps, ws, at, kept.detail, 'unknown'));
        json(res, 502, { error: 'keep_failed', detail: kept.detail });
        return true;
      }
    }
    await setPendingChange(deps.store, ws, null, null);
    await recordSubscriptionPeriod(deps.store, ws, { periodEnd: state.periodEnd ? new Date(state.periodEnd) : null, cancelAtPeriodEnd: false });
    const plan = await getWorkspacePlan(deps.store, ws);
    await recordPlanChangeRequest(deps.store, {
      workspaceId: ws, actorUserId: actor, kind: 'keep',
      from: { plan: plan.stored, interval: plan.interval, visits: plan.visits }, to: null, reasons: [], note: null,
    });
    json(res, 200, { ok: true });
    return true;
  }

  // EARLY ACCESS: nothing paid is on file to come down from.
  if (!deps.paidPlansOpen) {
    json(res, 409, { error: 'paid_plans_not_open' });
    return true;
  }
  const target = readTarget(body);
  if (target === null) {
    json(res, 400, { error: 'bad_purchase' });
    return true;
  }
  const survey = readSurvey(body);
  if (survey === null) {
    json(res, 400, { error: 'bad_survey' });
    return true;
  }
  const customer = await getStripeCustomer(deps.store, ws);
  if (customer === null) {
    json(res, 409, { error: 'no_customer' });
    return true;
  }
  const state = await getSubscriptionState(deps.store, ws);
  if (state.pending !== null || state.cancelAtPeriodEnd || state.scheduleId !== null) {
    json(res, 409, { error: 'change_pending' });
    return true;
  }
  const onFile = await getActiveSubscription(stripe, customer, deps.fetchImpl);
  if (!onFile.ok) {
    json(res, 502, { error: 'downgrade_failed', detail: onFile.detail });
    return true;
  }
  if (onFile.subscription === null) {
    json(res, 409, { error: 'no_subscription' });
    return true;
  }
  const current = onFile.subscription;
  const to: TierRef = target.plan === 'free'
    ? { plan: 'free', interval: current.interval, visits: null }
    : { plan: target.plan, interval: target.interval ?? current.interval, visits: target.visits };
  if (planChangeVerdict(current, to) !== 'downgrade') {
    json(res, 409, { error: 'not_a_downgrade' });
    return true;
  }
  // CVL-588 S7 (extra_visits on): a schedule onto the top step on monthly billing (Scale 500k → Pro 500k) needs a
  // monthly limit, as checkout and /change do. It rides the marker (a held downgrade keeps it: plan-change-marker.ts)
  // and is stored once the schedule exists, compare-and-set against the limit on file at the claim.
  const purchase = to.plan === 'free' ? null : readPurchase({ kind: 'plan', plan: to.plan, interval: to.interval, visits: to.visits });
  const limit = purchase?.kind === 'plan' ? await limitForPlan(deps.store, ws, purchase, body?.monthly_cap_usd) : { ok: true as const, capUsd: null };
  if (!limit.ok) {
    json(res, 409, limit.body);
    return true;
  }
  if (limit.capUsd !== null) await carryLimit(deps.store, ws, at, limit.capUsd);

  let pending: PendingChange;
  let scheduleId: string | null = null;
  let periodEnd = current.periodEnd;
  if (to.plan === 'free') {
    const cancelled = await setCancelAtPeriodEnd(stripe, current.id, true, deps.fetchImpl);
    if (!cancelled.ok) {
      if (!definitelyRefused(cancelled)) return held(await hold(deps, ws, at, cancelled.detail, 'unknown'));
      json(res, 502, { error: 'downgrade_failed', detail: cancelled.detail });
      return true;
    }
    periodEnd = cancelled.periodEnd ?? periodEnd;
    pending = { plan: 'free', interval: null, visits: null };
  } else {
    // A schedule still attached from an earlier change that has since landed
    // (its note is spent) would refuse a second one: release it first.
    if (current.scheduleId !== null) {
      const released = await releaseSchedule(stripe, current.scheduleId, deps.fetchImpl);
      if (!released.ok) {
        // CVL-400: no answer may have released it — HELD, never dropped (plan-change-marker.ts hold()).
        if (!definitelyRefused(released)) return held(await hold(deps, ws, at, released.detail, 'unknown'));
        json(res, 502, { error: 'downgrade_failed', detail: released.detail });
        return true;
      }
    }
    const scheduled = await scheduleDowngrade(
      stripe,
      { subscriptionId: current.id, current: tierOf(current), to, workspaceId: ws, actorUserId: actor, referralCode: await storedAffiliateCode(deps.store as never, ws) },
      deps.fetchImpl,
    );
    if (!scheduled.ok) {
      if (!definitelyRefused(scheduled)) return held(await hold(deps, ws, at, scheduled.detail, current.scheduleId !== null));
      json(res, 502, { error: 'downgrade_failed', detail: scheduled.detail });
      return true;
    }
    scheduleId = scheduled.scheduleId;
    pending = { plan: to.plan, interval: to.interval, visits: to.visits };
    if (limit.capUsd !== null) await storeCarriedLimit(deps.store, ws, at, null);
  }
  // THE NOTE, NEVER THE PLAN: what Stripe has been asked to do and when.
  await recordSubscriptionPeriod(deps.store, ws, { periodEnd, cancelAtPeriodEnd: to.plan === 'free' });
  await setPendingChange(deps.store, ws, pending, scheduleId);
  await recordPlanChangeRequest(deps.store, {
    workspaceId: ws,
    actorUserId: actor,
    kind: to.plan === 'free' ? 'cancel' : 'downgrade',
    from: tierOf(current),
    to: { plan: pending.plan, interval: pending.interval, visits: pending.visits },
    reasons: survey.reasons,
    note: survey.note,
  });
  json(res, 200, { ok: true, pending: { ...pending, on: periodEnd?.toISOString() ?? null } });
  return true;
  }
}
