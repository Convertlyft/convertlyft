import type { PgDriver } from './connections-store.ts';
import type { StripeEnv } from './stripe-env.ts';
import { getActiveSubscription, readSubscription, stripeCall, type ActiveSubscription } from './stripe-client.ts';
import { getLatestSubscription, getSubscription, scheduleDowngrade, stripeGone } from './stripe-subscription.ts';
import { captureSignal } from '../../../packages/db/src/server-errors.ts';
import { getStripeCustomer, getSubscriptionState, setPendingChange } from '../../../packages/db/src/workspace-plan.ts';
import { EXTRA_VISITS_FLAG, PRO_STEPS } from '../../../packages/db/src/pricing-v2.ts';
import { isFlagOn } from '../../../packages/db/src/runtime-flags.ts';
import { storedAffiliateCode } from './plan-metadata.ts';

/**
 * CVL-400 row 11 (0447): ONE CHANGE TO AN ACCOUNT'S SUBSCRIPTION AT A TIME.
 *
 * Every path that touches the subscription's schedule — POST /connect/billing/change, /downgrade,
 * /keep (and the billing sweep, which settles what is left) — enters through `enterChange`: an
 * atomic conditional claim of `billing_accounts.plan_change_at`. Another holder under 5 minutes old
 * is a 409. One OLDER than that is a change whose answer never came: it is reconciled from Stripe
 * under that same marker before anything else runs. The caller clears only the marker it holds
 * (`leaveChange`, by its claim time), and keeps it when its own outcome is unknown.
 *
 * `plan_change_to` says what the holder asked for: a tier (plan/interval/visits) for /change, which
 * a reconcile can check on Stripe; `downgrade` / `keep` / `admin-move` for the others, whose
 * outcomes are recorded when they happen, so a stale one only needs clearing.
 */

export interface MarkerDeps {
  store: PgDriver;
  stripe: StripeEnv | null;
  fetchImpl: typeof fetch;
}

export type Outcome = { status: number; body: Record<string, unknown>; keepMarker?: boolean };
type Settled = 'done' | 'not_restored' | 'unknown';

/**
 * How long a claimed change may run before its outcome counts as lost. Well above the worst case of
 * one holder's Stripe calls (a handful, each bounded at 10 s), so a slow holder is never taken over.
 */
export const IN_FLIGHT_MINUTES = 5;

export const tierOf = (s: { plan: string; interval: string | null; visits: number | null }) => `${s.plan}/${s.interval}/${s.visits}`;

/**
 * HOLD: an outcome Stripe has not confirmed. The marker stays (reconciled later), its hold time is
 * kept from the FIRST hold (plan_change_held_since — a reclaim refreshes plan_change_at, never this),
 * ops hears of it (billing.plan_change_stuck; plan_change_stuck pages after 24 h), and the body says
 * whether a downgrade note is actually kept.
 */
export async function hold(deps: MarkerDeps, ws: string, at: number, detail: string, released: boolean | 'unknown'): Promise<Outcome> {
  // One warning per hold: only the update that STARTS the hold signals (a sweep re-running it does not).
  const started = await deps.store.query(`UPDATE billing_accounts SET plan_change_held_since = now() WHERE ${HELD} AND plan_change_held_since IS NULL RETURNING 1`, [ws, at]);
  if (started.length > 0) await captureSignal('connect', 'billing.plan_change_stuck', { workspace: ws }, { warning: true });
  const pending = (await getSubscriptionState(deps.store, ws)).pending;
  return {
    status: 502,
    body: { error: 'change_unconfirmed', detail, pending_kept: pending !== null, schedule_released: released },
    keepMarker: true,
  };
}

export type Entered =
  | { kind: 'busy' }
  | { kind: 'unsettled'; outcome: Outcome }
  | { kind: 'held'; at: number; reconciled: null | { outcome: 'applied' | 'refused' | 'cleared'; pendingRestored?: false } };

/**
 * Claim the account's one change for `to`, reconciling a stale holder first. On 'held' the caller
 * MUST `leaveChange(store, ws, at)` when done (unless it keeps the marker for a lost answer).
 */
export async function enterChange(deps: MarkerDeps, ws: string, to: string, actor: string | null, limitUsd: number | null = null): Promise<Entered> {
  const claim = await claimChange(deps.store, ws, to, limitUsd);
  if (claim.kind === 'busy') return { kind: 'busy' };
  if (claim.kind === 'claimed') return { kind: 'held', at: claim.at, reconciled: null };
  // A stale holder. Not a tier: its outcome was recorded when it happened; the marker is just left.
  if (!/^[a-z]+\//.test(claim.staleTo)) {
    if (claim.staleTo === 'downgrade' && claim.staleLimit !== null) await settleHeldDowngradeLimit(deps, ws, claim.at);
    await retarget(deps.store, ws, claim.at, to, limitUsd);
    return { kind: 'held', at: claim.at, reconciled: { outcome: 'cleared' } };
  }
  const settled = await reconcile(deps, ws, claim, actor);
  // HELD, never dropped on a guess (it is money): ops hears of it, the owner is told.
  if (settled.kind === 'unknown') return { kind: 'unsettled', outcome: await hold(deps, ws, claim.at, 'the earlier change could not be settled yet', 'unknown') };
  // Settled: the marker now belongs to this caller's own request.
  await retarget(deps.store, ws, claim.at, to, limitUsd);
  return { kind: 'held', at: claim.at, reconciled: settled.kind === 'not_restored' ? { outcome: settled.outcome, pendingRestored: false } : { outcome: settled.outcome } };
}

const HELD = `id = (SELECT billing_account_id FROM workspaces WHERE id = $1) AND (extract(epoch FROM plan_change_at) * 1000)::bigint = $2`;

/**
 * CVL-588 S7: the marker carries a monthly limit (0511's plan_change_limit, plan_change_limit_was) only while
 * extra_visits is on. Off, no statement here names those columns, so this code runs before 0511 is on prod. The flag
 * goes on only after 0511 is applied; a fresh claim with it on overwrites anything an earlier on-period left behind.
 */
const carriesLimit = (store: PgDriver): Promise<boolean> => isFlagOn(store as never, EXTRA_VISITS_FLAG);

/** The tier a change carrying a limit asks for: the top step, monthly. */
const TOP_MONTHLY = `pro/month/${PRO_STEPS.at(-1)!.visits}`;

/** The limit a downgrade asks for rides its marker (as /change's does from the claim). Only with the flag on. */
export async function carryLimit(store: PgDriver, ws: string, at: number, limitUsd: number): Promise<void> {
  await store.exec(`UPDATE billing_accounts SET plan_change_limit = $3 WHERE ${HELD}`, [ws, at, limitUsd]);
}

/**
 * Store the limit the marker carries. Compare-and-set: only while the limit on file is the one at the claim (a newer
 * limit another tab set is kept), or none at all (off is never a limit for the top step: t4g R1). `onlyTo`: and only
 * when the marker asked for that tier. Only with the flag on.
 */
export async function storeCarriedLimit(store: PgDriver, ws: string, at: number, onlyTo: string | null): Promise<void> {
  await store.exec(
    `UPDATE billing_accounts SET auto_scale_cap_usd = plan_change_limit
      WHERE ${HELD} AND plan_change_limit IS NOT NULL
        AND (auto_scale_cap_usd IS NULL OR auto_scale_cap_usd IS NOT DISTINCT FROM plan_change_limit_was)
        ${onlyTo === null ? '' : 'AND plan_change_to = $3'}`,
    onlyTo === null ? [ws, at] : [ws, at, onlyTo]);
}

/**
 * A downgrade whose answer never came, carrying a limit: if the subscription now shows a schedule whose next phase is
 * the top step, monthly (its phase metadata, scheduleDowngrade), it landed, so its limit is stored. A leftover schedule
 * for anything else, none at all, or no answer from Stripe: dropped. The account is then asked by the room and the
 * email, and nothing extra is charged without one.
 */
async function settleHeldDowngradeLimit(deps: MarkerDeps, ws: string, at: number): Promise<void> {
  if (deps.stripe === null) return;
  const customer = await getStripeCustomer(deps.store, ws);
  if (customer === null) return;
  const live = await getActiveSubscription(deps.stripe, customer, deps.fetchImpl);
  const scheduleId = live.ok ? live.subscription?.scheduleId : null;
  if (!scheduleId) return;
  const read = await stripeCall(deps.stripe, `/subscription_schedules/${encodeURIComponent(scheduleId)}`, { method: 'GET' }, deps.fetchImpl);
  const next = read.ok ? ((read.body.phases as Array<{ metadata?: Record<string, unknown> }> | undefined)?.[1]?.metadata ?? null) : null;
  if (next && `${next.cvl_plan}/${next.cvl_interval}/${next.cvl_visits}` === TOP_MONTHLY) await storeCarriedLimit(deps.store, ws, at, null);
}

/** Hand the marker this caller holds to its own request (by claim time); gone = taken over. */
async function retarget(store: PgDriver, ws: string, at: number, to: string, limitUsd: number | null): Promise<void> {
  const carry = await carriesLimit(store);
  const done = await store.query(
    `UPDATE billing_accounts SET plan_change_to = $3, plan_change_move = NULL, plan_change_held_since = NULL
            ${carry ? ', plan_change_limit = $4, plan_change_limit_was = auto_scale_cap_usd' : ''}
      WHERE ${HELD} RETURNING 1`, carry ? [ws, at, to, limitUsd] : [ws, at, to]);
  if (done.length === 0) throw new LostMarker(`plan-change marker on ${ws} was taken over`);
}

/** Thrown when this caller's marker was taken over: nothing more is written under it. */
export class LostMarker extends Error {}

/** The marker must still be the one this caller claimed (checked before a Stripe write). */
async function stillHeld(store: PgDriver, ws: string, at: number): Promise<void> {
  const [row] = await store.query<{ ok: boolean }>(`SELECT true AS ok FROM billing_accounts WHERE ${HELD}`, [ws, at]);
  if (!row) throw new LostMarker(`plan-change marker on ${ws} was taken over`);
}

/** Settle writes: one short transaction holding the account row, and only while the marker is ours. No Stripe call inside. */
async function underMarker(store: PgDriver, ws: string, at: number, fn: (tx: PgDriver) => Promise<void>): Promise<void> {
  await store.transaction(async (tx) => {
    const [row] = await tx.query<{ ok: boolean }>(`SELECT true AS ok FROM billing_accounts WHERE ${HELD} FOR UPDATE`, [ws, at]);
    if (!row) throw new LostMarker(`plan-change marker on ${ws} was taken over`);
    await fn(tx);
  });
}

/** Clear the marker this caller holds — by its claim time, never someone else's. */
export async function leaveChange(store: PgDriver, ws: string, at: number): Promise<void> {
  const carry = await carriesLimit(store);
  await store.exec(
    `UPDATE billing_accounts SET plan_change_at = NULL, plan_change_to = NULL, plan_change_move = NULL, plan_change_held_since = NULL
            ${carry ? ', plan_change_limit = NULL, plan_change_limit_was = NULL' : ''}
      WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)
        AND (extract(epoch FROM plan_change_at) * 1000)::bigint = $2`,
    [ws, at]);
}

/**
 * The claim, in one statement. Free: claimed for `to` (with the monthly limit it asks for, and the one on file now:
 * CVL-588). Held under 5 minutes: busy. Held longer: the SAME marker is refreshed (its tier, priced move and limit
 * kept) and handed back for reconciling.
 */
async function claimChange(store: PgDriver, ws: string, to: string, limitUsd: number | null): Promise<
  { kind: 'busy' } | { kind: 'claimed'; at: number } | { kind: 'stale'; at: number; staleTo: string; staleMove: string | null; staleLimit: string | null }
> {
  const carry = await carriesLimit(store);
  const [row] = await store.query<{ at: string; stale_to: string | null; stale_move: string | null; stale_limit?: string | null }>(
    `WITH prev AS (
       SELECT a.id, a.plan_change_at, a.plan_change_to, a.plan_change_move
              ${carry ? ', a.plan_change_limit, a.plan_change_limit_was, a.auto_scale_cap_usd' : ''} FROM billing_accounts a
        WHERE a.id = (SELECT billing_account_id FROM workspaces WHERE id = $1) FOR UPDATE)
     UPDATE billing_accounts b
        SET plan_change_at = clock_timestamp(),
            plan_change_to = CASE WHEN prev.plan_change_at IS NULL THEN $2 ELSE prev.plan_change_to END,
            plan_change_move = CASE WHEN prev.plan_change_at IS NULL THEN NULL ELSE prev.plan_change_move END
            ${carry ? `, plan_change_limit = CASE WHEN prev.plan_change_at IS NULL THEN $4::numeric ELSE prev.plan_change_limit END,
            plan_change_limit_was = CASE WHEN prev.plan_change_at IS NULL THEN prev.auto_scale_cap_usd ELSE prev.plan_change_limit_was END` : ''}
       FROM prev
      WHERE b.id = prev.id AND (prev.plan_change_at IS NULL OR prev.plan_change_at < now() - make_interval(mins => $3))
     RETURNING (extract(epoch FROM b.plan_change_at) * 1000)::bigint::text AS at,
               CASE WHEN prev.plan_change_at IS NULL THEN NULL ELSE coalesce(prev.plan_change_to, '') END AS stale_to,
               CASE WHEN prev.plan_change_at IS NULL THEN NULL ELSE prev.plan_change_move::text END AS stale_move
               ${carry ? ', CASE WHEN prev.plan_change_at IS NULL THEN NULL ELSE prev.plan_change_limit::text END AS stale_limit' : ''}`,
    carry ? [ws, to, IN_FLIGHT_MINUTES, limitUsd] : [ws, to, IN_FLIGHT_MINUTES]);
  if (!row) return { kind: 'busy' };
  return row.stale_to === null
    ? { kind: 'claimed', at: Number(row.at) }
    : { kind: 'stale', at: Number(row.at), staleTo: row.stale_to, staleMove: row.stale_move, staleLimit: row.stale_limit ?? null };
}

/**
 * A /change whose answer never came, settled from what Stripe shows now. The move it priced rides
 * the marker; any other move it released (named 'unconfirmed') is settled with it. MOOT — the moves
 * fail and the note goes — only when Stripe says for certain there is nothing: the subscription on
 * file is gone (404 resource_missing) or ended AND the customer has no newer live one, or there is
 * no customer at all. Anything else Stripe answers (a 400/401/403 — a
 * rotated key, our own bug) or does not answer is UNKNOWN: held, never dropped.
 */
async function reconcile(
  deps: MarkerDeps,
  ws: string,
  claim: { at: number; staleTo: string; staleMove: string | null },
  actor: string | null,
): Promise<{ kind: 'unknown' } | { kind: 'done' | 'not_restored'; outcome: 'applied' | 'refused' }> {
  const [acct] = await deps.store.query<{ sub: string | null }>(
    'SELECT stripe_subscription_id AS sub FROM billing_accounts WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [ws]);
  const others = acct?.sub
    ? await deps.store.query<{ id: string }>(`SELECT id::text FROM price_book_moves WHERE stripe_subscription_id = $1 AND status = 'pending' AND detail LIKE 'unconfirmed:%'`, [acct.sub])
    : [];
  const ids = [...new Set([...(claim.staleMove ? [claim.staleMove] : []), ...others.map((m) => m.id)])];
  if (deps.stripe === null) return { kind: 'unknown' };
  const moot = async () => {
    await underMarker(deps.store, ws, claim.at, async (tx) => {
      await failMoves(tx, ids);
      await setPendingChange(tx, ws, null, null);
    });
    return { kind: 'done' as const, outcome: 'refused' as const };
  };
  let live: ActiveSubscription | null = null;
  if (acct?.sub) {
    // By id, any status.
    const read = await stripeCall(deps.stripe, `/subscriptions/${encodeURIComponent(acct.sub)}`, { method: 'GET' }, deps.fetchImpl);
    if (!read.ok && !stripeGone(read)) return { kind: 'unknown' };
    const ended = !read.ok || read.body.status === 'canceled' || read.body.status === 'incomplete_expired';
    live = ended ? null : readSubscription(read.body);
    if (!ended && live === null) return { kind: 'unknown' }; // not naming our tier: a person looks
  }
  if (live === null) {
    // No id, or the one on file is gone or ended: the customer's newest subscription that has not
    // ended decides (a new live one keeps its note). Moot only when there is none.
    const customer = await getStripeCustomer(deps.store, ws);
    if (customer === null) return moot();
    const read = await getLatestSubscription(deps.stripe, customer, deps.fetchImpl);
    if (!read.ok) return stripeGone(read) ? moot() : { kind: 'unknown' };
    if ('unknown' in read) return { kind: 'unknown' };
    if (read.subscription === null) return moot();
    live = read.subscription;
  }
  const outcome = tierOf(live) === claim.staleTo ? 'applied' : 'refused';
  const settled = await settle(deps, ws, live, ids, claim.staleMove, outcome, `cvl-reconcile-${ws}-${claim.at}`, actor, true, claim.at);
  return settled === 'unknown' ? { kind: 'unknown' } : { kind: settled, outcome };
}

async function failMoves(store: PgDriver, ids: readonly string[]): Promise<void> {
  // A price book move is scheduled once, at publish, keyed by its id: it is named failed so the
  // Pricing tab shows it, instead of a release that looks deliberate.
  for (const id of ids) {
    await store.exec(`UPDATE price_book_moves SET status = 'failed', detail = 'its schedule was released for a plan change that did not go through; schedule it again' WHERE id = $1::uuid AND status = 'pending'`, [id]);
  }
}

/**
 * Settle a change whose outcome is known. Applied: the move that priced it completes (CF-06), any
 * other released move is superseded, and the downgrade note goes (the change replaced it).
 * Refused: Stripe is read FIRST. A schedule still on the subscription means the release never
 * landed: the moves stay pending and the note records that schedule. Otherwise the moves are named
 * failed and the owner's downgrade goes back on — keyed, never blind. A read that fails, or a
 * restore Stripe does not take for any reason but "no such subscription", keeps the note
 * ('unknown': the caller keeps the marker, ops is told). Only 404 resource_missing clears it.
 * Every DB write runs under the account row and only while the marker is this caller's.
 */
export async function settle(
  deps: MarkerDeps,
  ws: string,
  sub: ActiveSubscription,
  moves: readonly string[],
  priced: string | null,
  outcome: 'applied' | 'refused',
  key: string,
  actor: string | null,
  released: boolean,
  at: number,
): Promise<Settled> {
  if (outcome === 'applied') {
    const carry = await carriesLimit(deps.store); // read before the transaction, never inside it
    await underMarker(deps.store, ws, at, async (tx) => {
      for (const id of moves) {
        await tx.exec(
          id === priced
            ? `UPDATE price_book_moves SET status = 'applied', applied_at = now(), detail = 'completed by a plan change' WHERE id = $1::uuid AND status = 'pending'`
            : `UPDATE price_book_moves SET status = 'failed', detail = 'superseded: a plan change completed another move' WHERE id = $1::uuid AND status = 'pending'`,
          [id]);
      }
      if (released) await setPendingChange(tx, ws, null, null);
      // CVL-588 S7: the monthly limit a change to the top step, monthly, asked for lands with it (storeCarriedLimit).
      if (carry) await storeCarriedLimit(tx, ws, at, TOP_MONTHLY);
    });
    return 'done';
  }
  if (!released) {
    await underMarker(deps.store, ws, at, (tx) => failMoves(tx, moves));
    return 'done';
  }
  const now = await getSubscription(deps.stripe!, sub.id, deps.fetchImpl);
  if (!now.ok) return 'unknown';
  const pending = (await getSubscriptionState(deps.store, ws)).pending;
  if (now.subscription?.scheduleId) {
    // A schedule is on the subscription: the release never landed, or an earlier restore did.
    // Recorded, not doubled; the moves on it stay pending.
    const scheduleId = now.subscription.scheduleId;
    if (pending !== null) await underMarker(deps.store, ws, at, (tx) => setPendingChange(tx, ws, pending, scheduleId));
    return 'done';
  }
  await underMarker(deps.store, ws, at, (tx) => failMoves(tx, moves));
  // The owner's downgrade goes back on, with its note. A free target rides cancel_at_period_end,
  // not a schedule, and was never released.
  if (pending === null || pending.plan === 'free' || pending.interval === null) return 'done';
  const to = { plan: pending.plan, interval: pending.interval, visits: pending.visits };
  await stillHeld(deps.store, ws, at); // before the Stripe write, never between it and its record
  const again = await scheduleDowngrade(deps.stripe!, { subscriptionId: sub.id, current: { plan: sub.plan, interval: sub.interval, visits: sub.visits }, to, workspaceId: ws, actorUserId: actor, referralCode: await storedAffiliateCode(deps.store as never, ws), key }, deps.fetchImpl);
  if (again.ok) {
    await setPendingChange(deps.store, ws, pending, again.scheduleId);
    return 'done';
  }
  if (!stripeGone(again)) return 'unknown';
  // Said, never silent: the subscription is gone, so is the note; the room asks the owner again.
  await underMarker(deps.store, ws, at, (tx) => setPendingChange(tx, ws, null, null));
  console.error(`[billing] ${ws}: the downgrade released for a refused change could not be put back: ${again.detail}`);
  return 'not_restored';
}
