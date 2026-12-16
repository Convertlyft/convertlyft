import type http from 'node:http';
import type { BillingRouteDeps } from './billing-routes.ts';
import { canTakePayment } from './stripe-env.ts';
import { getActiveSubscription, readPurchase } from './stripe-client.ts';
import { changeSubscriptionPlan, definitelyRefused, planChangeVerdict, releaseSchedule } from './stripe-subscription.ts';
import { enterChange, hold, leaveChange, LostMarker, settle, tierOf, type Outcome } from './plan-change-marker.ts';
import { billedByShopify, getStripeCustomer } from '../../../packages/db/src/workspace-plan.ts';
import { pinnedBook } from './price-book-routes.ts';
import { loadPublishedVersion, versionAmountCents } from '../../../packages/db/src/price-book.ts';
import { limitForPlan } from './billing-monthly-limit.ts';
import { storedAffiliateCode } from './plan-metadata.ts';

/**
 * CHANGE THE PLAN ON FILE — an upgrade, or a switch between monthly and yearly.
 *
 *   POST /connect/billing/change {ws, plan, interval}   owner -> {ok, plan, interval}
 *
 * IT ASKS STRIPE TO CHANGE THE ONE SUBSCRIPTION, AND WRITES NOTHING ITSELF.
 * `billing-routes.ts` still has no plan-change write, and neither does this
 * file: the tier is recorded by the webhook when Stripe reports
 * `customer.subscription.updated`, re-priced against `plans.ts` exactly as a
 * completed session is. Stripe invoices the prorated difference now
 * (`always_invoice`) and refuses the whole change if that invoice does not pay
 * (`error_if_incomplete`) — so a declined card is a 502 here and no event.
 *
 * Measured 2026-09-02, and why this route exists: with a plan on file a second
 * "Choose" opened a second Checkout — two subscriptions for one workspace —
 * and Stripe's portal has `subscription_update` off because our prices are
 * inline `price_data`, not catalogue Prices (`stripe-client.ts` argues why).
 *
 * WHAT IT REFUSES, and each is a 409 the room can say in words:
 *   no_customer               no Checkout has ever completed for the workspace
 *   no_subscription           Stripe has nothing active for that customer
 *   same_plan                 the tier AND interval already on file
 *   paid_plans_not_open       early access — everything is free for now
 *   downgrade                 a cheaper tier — not a change made now: it is
 *                             scheduled for the period end by
 *                             POST /connect/billing/downgrade (spec §5.6)
 *   limit_required, bad_cap   the top step on monthly billing with no monthly
 *                             limit, or one capRefusal refuses (CVL-588 S7,
 *                             only while extra_visits is on)
 *
 * OWNER-ONLY, like every billing write, and the role check runs BEFORE the
 * body is read so a refused caller learns nothing. A new route in this family
 * without `requireRole` is open — `stripe-plan-change.test.ts` pins it.
 */

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function handleBillingChangeRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: BillingRouteDeps,
): Promise<boolean> {
  if (url.pathname !== '/connect/billing/change' || (req.method ?? 'GET') !== 'POST') return false;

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
  // EARLY ACCESS (`early-access.ts`): no paid plan can be changed to yet.
  if (!deps.paidPlansOpen) {
    json(res, 409, { error: 'paid_plans_not_open' });
    return true;
  }
  // A change is always a tier; the body names the tier, the interval and (Scale) the step, nothing else.
  const purchase = readPurchase({ kind: 'plan', plan: body?.plan, interval: body?.interval, visits: body?.visits });
  if (purchase === null || purchase.kind !== 'plan') {
    json(res, 400, { error: 'bad_purchase' });
    return true;
  }
  // CVL-588 S7 (extra_visits on): moving to the top step on monthly billing needs a monthly limit, checked before
  // Stripe is asked. It rides the plan-change marker and is stored when the change settles as applied, now or when a
  // held change is reconciled, and only if nobody set another limit meanwhile (plan-change-marker.ts settle).
  const limit = await limitForPlan(deps.store, ws, purchase, body?.monthly_cap_usd);
  if (!limit.ok) {
    json(res, 409, limit.body);
    return true;
  }
  const customer = await getStripeCustomer(deps.store, ws);
  if (customer === null) {
    json(res, 409, { error: 'no_customer' });
    return true;
  }
  // CVL-400 review: ONE CHANGE AT A TIME per account (0447), claimed FIRST — Stripe, the moves and
  // the book are read under it, so another tab cannot slip a change in between. A second change
  // meanwhile is a 409. The claim time is this attempt's Idempotency-Key at Stripe. The marker is
  // cleared when the outcome is known, and KEPT when it is not (or on a throw): the next change after
  // 5 minutes reconciles it from Stripe before anything else.
  let entered: Awaited<ReturnType<typeof enterChange>>;
  try {
    entered = await enterChange(deps, ws, tierOf(purchase), authz.account.userId, limit.capUsd);
  } catch (error) {
    // Taken over while reconciling (a holder older than the window): the newer holder settles it.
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
  let keep = true;
  try {
    // An earlier change was just settled from Stripe: what is on file moved, so the owner chooses again.
    const out: Outcome = entered.reconciled !== null && entered.reconciled.outcome !== 'cleared'
      ? { status: 409, body: { error: 'previous_change_reconciled', outcome: entered.reconciled.outcome, ...(entered.reconciled.pendingRestored === false ? { pending_restored: false } : {}) } }
      : await changeUnderClaim(deps, ws, customer, purchase, entered.at, authz.account.userId);
    keep = out.keepMarker === true;
    json(res, out.status, out.body);
    return true;
  } catch (error) {
    // Taken over (a holder older than the window): the newer holder settles it; this request stops.
    if (!(error instanceof LostMarker)) throw error;
    keep = true;
    json(res, 409, { error: 'change_in_flight' });
    return true;
  } finally {
    if (!keep) await leaveChange(deps.store, ws, entered.at);
  }
}

async function changeUnderClaim(deps: BillingRouteDeps, ws: string, customer: string, purchase: Extract<NonNullable<ReturnType<typeof readPurchase>>, { kind: 'plan' }>, at: number, actor: string): Promise<Outcome> {
  const stripe = deps.stripe!;
  // STRIPE IS THE TRUTH ABOUT WHAT IS ON FILE, not `workspaces.plan`: the
  // column is written by the webhook after the fact, and a change is judged
  // against the subscription it will actually be applied to.
  const onFile = await getActiveSubscription(stripe, customer, deps.fetchImpl);
  if (!onFile.ok) return { status: 502, body: { error: 'change_failed', detail: onFile.detail } };
  if (onFile.subscription === null) return { status: 409, body: { error: 'no_subscription' } };
  const sub = onFile.subscription;
  const verdict = planChangeVerdict(sub, purchase);
  if (verdict !== 'change') return { status: 409, body: { error: verdict } };
  // CVL-400 (Orchestrator ruling 2026-10-22): a plan set to end (the Free downgrade rides
  // cancel_at_period_end, read live here) is resumed first, never upgraded into — no hidden flag
  // change, and no charge for a subscription that then cancels anyway.
  if (sub.cancelAtPeriodEnd) return { status: 409, body: { error: 'cancel_pending', period_end: sub.periodEnd?.toISOString() ?? null } };
  // Admin A4 (R7 A): priced from the account's pinned price book version — or, during a price
  // increase's notice, from the version the pending move goes to (CVL-400 CF-06, owner 2026-10-21):
  // the change completes the move rather than cancelling the increase.
  const moves = await deps.store.query<{ id: string; to_version: number }>(
    `SELECT id::text, to_version FROM price_book_moves WHERE stripe_subscription_id = $1 AND status = 'pending' ORDER BY created_at DESC`,
    [sub.id]);
  const book = moves[0] && sub.scheduleId !== null ? await loadPublishedVersion(deps.store, moves[0].to_version) : await pinnedBook(deps.store, ws);
  if (book === null || versionAmountCents(book, purchase) === null) return { status: 409, body: { error: 'not_in_price_book' } };
  // R8 A: RELEASE BEFORE CHANGE. A schedule on the subscription (a pending downgrade, or a price
  // book move) would rewrite the item at its next phase; the change replaces it, so the schedule
  // goes first. CVL-400 (CON-284): the pending note on file is NOT cleared here — only once Stripe's
  // outcome is known — so a crash or a lost answer never loses the owner's downgrade unrecorded.
  const released = sub.scheduleId === null ? [] : moves;
  // The move that priced this change rides the marker, so a reconcile completes THAT one.
  if (released[0]) {
    await deps.store.exec(
      `UPDATE billing_accounts SET plan_change_move = $3::uuid
        WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1) AND (extract(epoch FROM plan_change_at) * 1000)::bigint = $2`,
      [ws, at, released[0].id]);
  }
  if (sub.scheduleId !== null) {
    const gone = await releaseSchedule(stripe, sub.scheduleId, deps.fetchImpl);
    // A definite refusal released nothing; no answer may have released it.
    if (!gone.ok) return definitelyRefused(gone) ? { status: 502, body: { error: 'change_failed', detail: gone.detail } } : await hold(deps, ws, at, gone.detail, 'unknown');
  }
  const changed = await changeSubscriptionPlan(
    stripe,
    {
      subscriptionId: sub.id,
      itemId: sub.itemId,
      plan: purchase.plan,
      interval: purchase.interval,
      visits: purchase.visits,
      workspaceId: ws,
      actorUserId: actor,
      referralCode: await storedAffiliateCode(deps.store as never, ws),
      book,
      key: `cvl-change-${ws}-${at}`,
    },
    deps.fetchImpl,
  );
  // A definite refusal is a refusal. No answer (a timeout, a 5xx) may have landed — Stripe is read
  // again: the new tier means it went through; anything else is HELD (hold(): marker and note kept).
  let outcome: 'applied' | 'refused' | 'unconfirmed' = changed.ok ? 'applied' : definitelyRefused(changed) ? 'refused' : 'unconfirmed';
  if (outcome === 'unconfirmed') {
    const after = await getActiveSubscription(stripe, customer, deps.fetchImpl);
    if (after.ok && after.subscription !== null && tierOf(after.subscription) === tierOf(purchase)) outcome = 'applied';
  }
  if (outcome === 'unconfirmed') {
    for (const m of released) {
      await deps.store.exec(`UPDATE price_book_moves SET detail = 'unconfirmed: its schedule was released for a plan change whose outcome is not known yet; settled on the next change' WHERE id = $1::uuid AND status = 'pending'`, [m.id]);
    }
    console.error(`[billing] ${ws}: plan change answer was lost; pending downgrade kept on file; reconciled on the next change`);
    return hold(deps, ws, at, changed.ok ? '' : changed.detail, sub.scheduleId !== null);
  }
  const settled = await settle(deps, ws, sub, released.map((m) => m.id), released[0]?.id ?? null, outcome, `cvl-restore-${ws}-${at}`, actor, sub.scheduleId !== null, at);
  if (settled === 'unknown') return hold(deps, ws, at, changed.ok ? '' : changed.detail, true);
  if (outcome === 'refused') {
    // 502: the refusal came from upstream. The detail is Stripe's own sentence
    // (a declined card, most often) — never the request, which carried the key.
    return { status: 502, body: { error: 'change_failed', detail: changed.ok ? '' : changed.detail, ...(settled === 'not_restored' ? { pending_restored: false } : {}) } };
  }
  // Nothing else is written here. The room re-reads `/connect/billing` until the
  // webhook has landed the tier; this answer only says what was asked for.
  return { status: 200, body: { ok: true, plan: purchase.plan, interval: purchase.interval, visits: purchase.visits } };
}
