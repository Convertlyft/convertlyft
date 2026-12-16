import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PgDriver } from './connections-store.ts';
import type { StripeEnv } from './stripe-env.ts';
import { expectedAmountCents, readStep, type PriceBook, type Purchase } from './stripe-client.ts';
import { workspacePriceVersion } from '../../../packages/db/src/price-book.ts';
import { bookFor, pinVersion } from './price-book-routes.ts';
import { applyMoneyEvent, isMoneyEvent, recordPayment } from './stripe-money.ts';
import {
  grantMonthlyCredits,
  recordTopUpIn,
} from '../../../packages/db/src/credit-ledger.ts';
import {
  clearSubscriptionState,
  getWorkspacePlan,
  isStaleCancellation,
  recordSubscription,
  recordSubscriptionPeriod,
  setPendingChange,
  setStripeCustomer,
  setWorkspacePlan,
} from '../../../packages/db/src/workspace-plan.ts';
import { type PlanId, type PlanInterval, type SoldPlanId, billingPeriod, isPlanId, isPlanInterval, isSoldPlanId } from '../../../packages/db/src/plans.ts';
import { type ReservedDiscount, confirmCheckoutRedemption, reservedDiscount } from '../../../packages/db/src/promo.ts';
import { discountedTotalRefusal } from './stripe-discount.ts';
import { applyCreatedSubscription, applyFailedInvoice, applyPaidExtraVisits, applyPaidInvoice, isExtraVisitsInvoice, readPaidInvoice, readSubscriptionPeriod } from './stripe-webhook-live.ts';
import { setAutoScaleCap } from '../../../packages/db/src/auto-scale.ts';
import { limitFromMetadata } from './billing-monthly-limit.ts';

/**
 * THE ROUTE STRIPE ITSELF CALLS — a completed payment becomes ledger rows.
 *
 * Owner instruction, 2026-08-27, reversing D2 and the last clause of
 * `docs/DESIGN.md` §9 ("Stripe stays a placeholder", written 2026-08-26).
 * Everything else in §9 is untouched: the balance is still `sum(amount)`, the
 * price is still stated before the press, and measurement is still never
 * metered.
 *
 * ================= THE SIGNATURE IS THE WHOLE AUTHENTICATION =================
 *
 * api.stripe.com has no session with us and cannot be made to have one, so this
 * route sits outside the role gate exactly as the GitHub and Telegram webhooks
 * do, and carries its own gate instead: an HMAC over the RAW body, with the
 * timestamp Stripe signed alongside it. A re-serialized body is a different
 * byte string and will not verify, which is why the route reads bytes rather
 * than JSON and this function takes a string.
 *
 * UNCONFIGURED REFUSES. No `CVL_STRIPE_WEBHOOK_SECRET` means every delivery is
 * answered 503 and nothing is posted. A webhook that accepted unsigned payloads
 * when its secret was missing would let anybody who found the URL post
 * themselves credits — `github-webhook.ts` says the same thing about the same
 * hazard, and this one grants money rather than disconnecting an integration.
 *
 * THE TIMESTAMP IS CHECKED, not only the digest. Without it a captured delivery
 * could be replayed forever, and the idempotency marker only stops the SAME
 * event id — a five-minute window is Stripe's own recommendation and it is what
 * stops an old capture being useful.
 *
 * ================= WHY A RETRY CANNOT DOUBLE-GRANT =================
 *
 * Stripe retries anything that did not answer 2xx, for up to three days, and
 * may deliver the same event twice even on success. So the ledger rows and the
 * `stripe_events` marker are written IN ONE TRANSACTION, and the marker's
 * primary key is the guard. The order inside that transaction is: do the work,
 * then claim the event id. Claiming SECOND is deliberate —
 *
 *   - the marker records what the ledger ACTUALLY gained, which a marker
 *     written first could only guess at (a tier bought in an already-granted
 *     month applies the plan and grants nothing, and the row says 0), and
 *   - a conflict throws rather than returns, so the transaction rolls back and
 *     the second delivery's ledger rows go with it. Returning "duplicate" and
 *     letting the transaction commit would post the credits a second time while
 *     reporting that it had not — the worst available outcome.
 *
 * `tests/stripe-webhook.test.ts` delivers one real event twice and asserts the
 * balance after the second is the balance after the first.
 *
 * ================= WHAT IS DELIBERATELY NOT HANDLED =================
 *
 * `invoice.paid` — THE RENEWAL — IS READ BUT GRANTS NOTHING (step 5, 0270).
 * The monthly refill (`billing-refill.ts`) grants each period off the plan on
 * file, once, which is what made the renewal safe to leave unread for a year;
 * what a paid invoice now records is the END of the period it bought (the
 * room's "renews on") and that the card is good again (`payment_failed_at`
 * cleared). The shape was probed against Stripe's test API on 2026-10-12
 * (`stripe-webhook-live.ts`), not guessed.
 *
 * A REFUND OR A DISPUTE IS RECORDED, NEVER ACTED ON (admin A5, decisions doc
 * R13 A, 2026-10-11): `charge.refunded` and `charge.dispute.*` become an
 * append-only `stripe_money_events` row and, for a refund or a newly opened
 * dispute, a prefilled clawback / downgrade proposal the owner confirms or
 * dismisses in admin (`stripe-money.ts`). The ledger and the plan are untouched
 * here: taking credits back is a negative row a person authorises. Every other
 * unhandled event is acknowledged and ignored, which is what Stripe asks for and
 * what stops a retry storm over something we will never act on.
 *
 * EVERY COMPLETED CHECKOUT ALSO LEAVES A `payments` ROW (§5 Revenue), written in
 * the same transaction as its credits: Stripe's subtotal, discount, total,
 * currency and livemode, and the payment_intent a later refund is matched by.
 */

/** Stripe's own recommendation. Five minutes each way. */
const TOLERANCE_SECONDS = 300;

/** Constant-time compare that refuses on a length mismatch rather than throwing
 *  — the twin of the one in `github-install.ts`, kept local so the Stripe
 *  integration does not import from the GitHub one. */
function sameDigest(a: string, b: string): boolean {
  const given = Buffer.from(a, 'utf8');
  const expected = Buffer.from(b, 'utf8');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * `t=1756290000,v1=abc…,v1=def…` — Stripe may sign with more than one secret
 * during a rotation, so EVERY `v1` is tried and any match is a pass. A `v0`
 * entry belongs to an older scheme and is not accepted.
 */
export function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string | null,
  nowMs: number,
): boolean {
  if (!secret || !header) return false;
  let timestamp: string | null = null;
  const candidates: string[] = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 't') timestamp = value;
    else if (key === 'v1') candidates.push(value);
  }
  if (timestamp === null || candidates.length === 0) return false;

  const issued = Number(timestamp);
  if (!Number.isFinite(issued)) return false;

  const expected = createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
  // DIGEST FIRST, CLOCK SECOND — the same order `verifyInstallState` keeps, for
  // the same reason: an unsigned value has no trustworthy timestamp to judge,
  // and refusing it as "expired" would tell a forger their signature was fine.
  if (!candidates.some((candidate) => sameDigest(candidate, expected))) return false;

  const ageSeconds = Math.abs(nowMs / 1000 - issued);
  return ageSeconds <= TOLERANCE_SECONDS;
}

/** Sign a payload the way Stripe does. Exported for the tests, which is the
 *  only honest way to exercise the verification path while no real endpoint
 *  exists — see `docs/blocking.md`. */
export function signStripePayload(rawBody: string, secret: string, atMs: number): string {
  const t = Math.floor(atMs / 1000);
  const v1 = createHmac('sha256', secret).update(`${t}.${rawBody}`, 'utf8').digest('hex');
  return `t=${t},v1=${v1}`;
}

/* ------------------------------------------------------------------------- *
 * Reading a completed session
 * ------------------------------------------------------------------------- */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface CompletedSession {
  readonly workspaceId: string;
  readonly purchase: Purchase;
  readonly actorUserId: string | null;
  /** Stripe's `customer` on the session — the id the billing portal opens on. */
  readonly customerId: string | null;
}

/**
 * What the session says was bought, or a REASON it cannot be acted on.
 *
 * THE METADATA IS OURS AND THE SIGNATURE PROVES IT CAME BACK FROM STRIPE, so it
 * cannot be edited in the browser. The amount is re-derived and compared
 * anyway. That check costs one multiplication and it is the difference between
 * "the metadata says Growth" and "Stripe collected $49" — if those two ever
 * disagree, something has gone wrong that no amount of trusting the metadata
 * would survive.
 */
export function readCompletedSession(
  object: Record<string, unknown>,
  /** 0255 (R6 A): the discount WE reserved for this session, read from our own
   *  record by the redemption id in its metadata; null = no discount allowed. */
  discount: { readonly percentOff: number; readonly couponId: string | null } | null = null,
  /** A4 (R7 A): the price book version the session was priced at; null = plans.ts (tests and pre-book sessions). */
  book: PriceBook | null = null,
): { ok: true; session: CompletedSession } | { ok: false; reason: string } {
  const status = object.payment_status;
  // `no_payment_required` is a legitimate paid state (a full discount). An
  // `unpaid` session is a person who reached the page and did not pay.
  if (status !== 'paid' && status !== 'no_payment_required') {
    return { ok: false, reason: `payment_status is ${String(status)}` };
  }

  const metadata = (object.metadata ?? {}) as Record<string, unknown>;
  const workspaceId = metadata.workspace_id;
  if (typeof workspaceId !== 'string' || !UUID_RE.test(workspaceId)) {
    return { ok: false, reason: 'no workspace on the session' };
  }
  const actor = metadata.cvl_actor;
  const actorUserId = typeof actor === 'string' && UUID_RE.test(actor) ? actor : null;

  let purchase: Purchase;
  if (metadata.cvl_kind === 'plan') {
    const plan = metadata.cvl_plan;
    if (!isSoldPlanId(plan)) return { ok: false, reason: 'the session names no tier we sell' };
    // Sessions created before yearly billing carry no interval; they were months.
    const interval = metadata.cvl_interval ?? 'month';
    if (!isPlanInterval(interval)) return { ok: false, reason: 'the session names no interval we sell' };
    // 0268: the Scale step rides on the session too, and is priced below like the rest.
    const visits = readStep(plan, metadata.cvl_visits);
    if (visits === undefined) return { ok: false, reason: 'the session names no Scale step we sell' };
    purchase = { kind: 'plan', plan, interval, visits };
  } else if (metadata.cvl_kind === 'topup') {
    const packs = Number(metadata.cvl_packs);
    if (!Number.isInteger(packs) || packs < 1) {
      return { ok: false, reason: 'the session names no whole number of packs' };
    }
    purchase = { kind: 'topup', packs };
  } else {
    return { ok: false, reason: 'the session is not one of ours' };
  }

  const total = object.amount_total;
  const expected = expectedAmountCents(purchase, book);
  // The figures, never the session object: an error message is a log line
  // and a session carries a customer's address.
  if (discount === null) {
    if (typeof total !== 'number' || total !== expected) {
      return { ok: false, reason: `amount_total ${String(total)} is not the ${expected} we priced` };
    }
  } else {
    const refused = discountedTotalRefusal(object, expected, discount);
    if (refused !== null) return { ok: false, reason: refused };
  }

  const customer = object.customer;
  const customerId = typeof customer === 'string' && customer.length > 0 ? customer : null;
  return { ok: true, session: { workspaceId, purchase, actorUserId, customerId } };
}

/**
 * `customer.subscription.deleted` — Stripe has ended the subscription, whether
 * the owner cancelled on the portal or dunning ran out. The workspace returns
 * to Free: the tier a lapsed subscriber is told they keep ("Free keeps 1 site
 * and your account alive at $0"). The subscription carries our metadata
 * because `createCheckoutSession` put it on `subscription_data`.
 */
export function readDeletedSubscription(
  object: Record<string, unknown>,
): { ok: true; workspaceId: string; subscriptionId: string | null } | { ok: false; reason: string } {
  const metadata = (object.metadata ?? {}) as Record<string, unknown>;
  const workspaceId = metadata.workspace_id;
  if (typeof workspaceId !== 'string' || !UUID_RE.test(workspaceId)) {
    return { ok: false, reason: 'no workspace on the subscription' };
  }
  return { ok: true, workspaceId, subscriptionId: typeof object.id === 'string' ? object.id : null };
}

/**
 * `customer.subscription.updated` — Stripe's signed word that the ONE
 * subscription now carries a different tier or interval. It is how a change
 * made by `POST /connect/billing/change` becomes the tier on file: the route
 * writes nothing, this does. The item is RE-PRICED AGAINST `plans.ts`, exactly
 * as a completed session's total is, so metadata alone never sets a tier.
 *
 * Only an ACTIVE subscription counts. A change whose prorated invoice did not
 * pay never reaches this state (`error_if_incomplete` refuses it), and a
 * subscription in `past_due` or `incomplete` is not one we hand a tier to.
 * This event also fires on every renewal and on Stripe's own bookkeeping; the
 * handler compares to what is on file and does nothing when nothing changed.
 */
export function readUpdatedSubscription(
  object: Record<string, unknown>,
  book: PriceBook | null = null,
): { ok: true; change: { workspaceId: string; plan: SoldPlanId; interval: PlanInterval; visits: number | null } } | { ok: false; reason: string } {
  if (object.status !== 'active') return { ok: false, reason: `status is ${String(object.status)}` };
  const metadata = (object.metadata ?? {}) as Record<string, unknown>;
  const workspaceId = metadata.workspace_id;
  if (typeof workspaceId !== 'string' || !UUID_RE.test(workspaceId)) {
    return { ok: false, reason: 'no workspace on the subscription' };
  }
  const plan = metadata.cvl_plan;
  if (!isSoldPlanId(plan)) return { ok: false, reason: 'the subscription names no tier we sell' };
  const interval = metadata.cvl_interval ?? 'month';
  if (!isPlanInterval(interval)) return { ok: false, reason: 'the subscription names no interval we sell' };
  const visits = readStep(plan, metadata.cvl_visits);
  if (visits === undefined) return { ok: false, reason: 'the subscription names no Scale step we sell' };
  const item = (object.items as { data?: Array<{ price?: Record<string, unknown> }> } | undefined)?.data?.[0];
  const amount = item?.price?.unit_amount;
  const billed = (item?.price?.recurring as { interval?: unknown } | undefined)?.interval;
  const expected = expectedAmountCents({ kind: 'plan', plan, interval, visits }, book);
  if (typeof amount !== 'number' || amount !== expected || billed !== interval) {
    return { ok: false, reason: `the item is ${String(amount)}/${String(billed)}, not the ${expected}/${interval} we price` };
  }
  return { ok: true, change: { workspaceId, plan, interval, visits } };
}

/* ------------------------------------------------------------------------- *
 * Applying it
 * ------------------------------------------------------------------------- */

/** Thrown to roll a transaction back when the event turns out to have been
 *  applied already. Not an error condition — the correct answer to a retry. */
class AlreadyApplied extends Error {}

export type StripeWebhookOutcome = { status: number; body: unknown };

export interface StripeWebhookDeps {
  store: PgDriver;
  /** `null` when no test key is configured — the route then refuses. */
  stripe: StripeEnv | null;
  raw: string;
  signature: string | null;
  now?: Date;
  /** Asks Stripe whether a failed invoice has since been paid (CVL-400); the route passes it. */
  fetchImpl?: typeof fetch;
}

export async function handleStripeWebhook(
  deps: StripeWebhookDeps,
): Promise<StripeWebhookOutcome> {
  const { store, stripe, raw, signature } = deps;
  const now = deps.now ?? new Date();

  if (stripe === null || stripe.webhookSecret === null) {
    // 503 rather than 401: the caller did nothing wrong, WE are not set up. It
    // also keeps "not configured" distinguishable from "forged" in a log.
    return { status: 503, body: { error: 'stripe_not_configured' } };
  }
  if (!verifyStripeSignature(raw, signature, stripe.webhookSecret, now.getTime())) {
    return { status: 401, body: { error: 'bad_signature' } };
  }

  let event: { id?: unknown; type?: unknown; created?: unknown; livemode?: unknown; data?: { object?: unknown } };
  try {
    event = JSON.parse(raw) as typeof event;
  } catch {
    return { status: 400, body: { error: 'invalid body' } };
  }
  const eventId = typeof event.id === 'string' ? event.id : null;
  const eventType = typeof event.type === 'string' ? event.type : null;
  // SEC-06: Stripe's own event time, the clock a stale cancellation is judged by.
  const eventAt = typeof event.created === 'number' ? new Date(event.created * 1000) : null;
  if (eventId === null || eventType === null) {
    return { status: 400, body: { error: 'invalid body' } };
  }
  // CVL-400 (CF NV-09): money moves only in the key's own mode. A live deployment never applies a
  // sandbox (test-mode) payment, and a test deployment (staging) never a live one. stripeEnv accepts
  // only sk_live_ or sk_test_ as the secret (never rk_), so the prefix is the mode. An event that does
  // not say its mode is treated as the other one: acknowledged (Stripe stops retrying), applied never.
  // This check sits before every branch below, so no event type reaches money in the wrong mode.
  const keyLive = stripe.secretKey.startsWith('sk_live_');
  if (event.livemode !== keyLive) {
    console.warn(`[stripe-webhook] ignored ${eventId} (${eventType}): livemode=${String(event.livemode)}, key mode=${keyLive ? 'live' : 'test'}`);
    return { status: 200, body: { ok: true, ignored: eventType, reason: 'mode_mismatch' } };
  }

  // A refund or a dispute: recorded with a proposal for the owner, nothing moved.
  if (isMoneyEvent(eventType)) {
    const object = event.data?.object;
    if (object === null || typeof object !== 'object' || Array.isArray(object)) {
      return { status: 400, body: { error: 'invalid body' } };
    }
    return applyMoneyEvent(store, { eventId, eventType, object: object as Record<string, unknown> });
  }

  // Acknowledged and ignored — see the header.
  if (
    eventType !== 'checkout.session.completed' &&
    eventType !== 'customer.subscription.created' &&
    eventType !== 'customer.subscription.deleted' &&
    eventType !== 'customer.subscription.updated' &&
    eventType !== 'invoice.paid' &&
    eventType !== 'invoice.payment_failed'
  ) {
    return { status: 200, body: { ok: true, ignored: eventType } };
  }

  const object = event.data?.object;
  if (object === null || typeof object !== 'object' || Array.isArray(object)) {
    return { status: 400, body: { error: 'invalid body' } };
  }

  /** A FAILED PAYMENT (0270): the marker and the grace clock — `stripe-webhook-live.ts`. */
  if (eventType === 'invoice.payment_failed') {
    return applyFailedInvoice(store, { id: eventId, type: eventType }, object as Record<string, unknown>, eventAt ?? now, deps.fetchImpl ? { stripe, fetchImpl: deps.fetchImpl } : undefined);
  }

  /** A PAID INVOICE — the renewal (0270): the next period end, the failure cleared. No credits. */
  if (eventType === 'invoice.paid') {
    const paid = readPaidInvoice(object as Record<string, unknown>);
    // CVL-590 S6: the month's extra-visits invoice clears its own failure, never a renewal's order.
    if (!paid.ok && isExtraVisitsInvoice(object as Record<string, unknown>)) {
      return applyPaidExtraVisits(store, { id: eventId, type: eventType }, object as Record<string, unknown>, deps.fetchImpl ? { stripe, fetchImpl: deps.fetchImpl } : undefined);
    }
    if (!paid.ok) return { status: 200, body: { ok: true, ignored: eventType, reason: paid.reason } };
    return applyPaidInvoice(store, { id: eventId, type: eventType }, paid);
  }

  /** A NEW SUBSCRIPTION (0270): only its period end and cancel flag — `stripe-webhook-live.ts`. */
  if (eventType === 'customer.subscription.created') {
    return applyCreatedSubscription(store, object as Record<string, unknown>);
  }

  /**
   * THE SUBSCRIPTION HAS ENDED — the owner cancelled on Stripe's page, or
   * dunning ran out. Back to Free, and a marker so a redelivery is a no-op.
   * No ledger row: the credits already granted stay granted; what stops is
   * the next refill, which reads `plan` (see `billing-refill.ts`).
   */
  if (eventType === 'customer.subscription.deleted') {
    const gone = readDeletedSubscription(object as Record<string, unknown>);
    if (!gone.ok) {
      return { status: 200, body: { ok: true, ignored: eventType, reason: gone.reason } };
    }
    // Pricing v2 V8: "Delete everything" erases the Stripe customer, and Stripe then ends its
    // subscription and tells us. The site is gone: there is nothing to move to Free, and a marker
    // row could not reference it (stripe_events.workspace_id) — acknowledged, not retried for days.
    if ((await store.query<{ one: number }>('SELECT 1 AS one FROM workspaces WHERE id = $1', [gone.workspaceId])).length === 0) {
      return { status: 200, body: { ok: true, ignored: eventType, reason: 'workspace_erased' } };
    }
    // SEC-06: Stripe does not promise order. A deletion of a subscription that
    // is not the one on file, or older than the last billing change, ends
    // nothing — it would demote a workspace that is paying now.
    if (await isStaleCancellation(store, gone.workspaceId, gone.subscriptionId, eventAt)) {
      return { status: 200, body: { ok: true, ignored: eventType, reason: 'stale_subscription' } };
    }
    try {
      await store.transaction(async (tx) => {
        await setWorkspacePlan(tx, gone.workspaceId, 'free');
        // 0270: no period, no pending change, no schedule, nothing unpaid.
        await clearSubscriptionState(tx, gone.workspaceId);
        const claimed = await tx.query<{ event_id: string }>(
          `INSERT INTO stripe_events (event_id, event_type, workspace_id, applied, credits)
                VALUES ($1, $2, $3::uuid, 'cancel', 0)
           ON CONFLICT (event_id) DO NOTHING
             RETURNING event_id`,
          [eventId, eventType, gone.workspaceId],
        );
        if (claimed.length === 0) throw new AlreadyApplied();
      });
      return { status: 200, body: { ok: true, applied: 'cancel' } };
    } catch (error) {
      if (error instanceof AlreadyApplied) {
        return { status: 200, body: { ok: true, duplicate: true } };
      }
      return { status: 500, body: { error: 'not_applied', detail: String(error) } };
    }
  }

  /**
   * THE TIER OR INTERVAL CHANGED on the subscription — the second half of
   * `POST /connect/billing/change`. No credits move: 0135's header decided
   * that a tier bought inside a funded month grants nothing, and the next
   * refill grants the new tier's amount. The marker records what happened;
   * an event that changes nothing on file is acknowledged without one.
   */
  if (eventType === 'customer.subscription.updated') {
    const subMeta = ((object as { metadata?: Record<string, unknown> }).metadata ?? {}) as Record<string, unknown>;
    const priced = await bookFor(store, subMeta);
    if (!priced.ok) {
      return { status: 200, body: { ok: true, ignored: eventType, reason: priced.reason } };
    }
    const changed = readUpdatedSubscription(object as Record<string, unknown>, priced.book);
    if (!changed.ok) {
      return { status: 200, body: { ok: true, ignored: eventType, reason: changed.reason } };
    }
    const { workspaceId, plan, interval, visits } = changed.change;
    // 0270: the period end and the cancel flag land on EVERY active update —
    // a cancel at period end, a renewal — whether or not the tier moved.
    const period = readSubscriptionPeriod(object as Record<string, unknown>);
    if (period !== null) await recordSubscriptionPeriod(store, workspaceId, period);
    const onFile = await getWorkspacePlan(store, workspaceId);
    const pinnedNow = (await workspacePriceVersion(store, workspaceId))?.version ?? null;
    const samePin = priced.book === null || pinnedNow === priced.book.version;
    if (onFile.stored === plan && onFile.interval === interval && onFile.visits === visits && samePin) {
      return { status: 200, body: { ok: true, ignored: eventType, reason: 'nothing changed' } };
    }
    try {
      await store.transaction(async (tx) => {
        await setWorkspacePlan(tx, workspaceId, plan, interval, visits);
        // The tier moved: a downgrade that was pending has landed (or was
        // overtaken); either way the note and its schedule are spent.
        await setPendingChange(tx, workspaceId, null, null);
        const subId = (object as { id?: unknown }).id;
        await recordSubscription(tx, workspaceId, typeof subId === 'string' ? subId : null, eventAt ?? now);
        // R8 A: a schedule phase has started (its metadata is now the subscription's): the pin moves, the move is done.
        await pinVersion(tx, workspaceId, priced.book);
        if (priced.book !== null && typeof subId === 'string') {
          await tx.exec(
            `UPDATE price_book_moves SET status = 'applied', applied_at = now()
              WHERE stripe_subscription_id = $1 AND status = 'pending' AND to_version = $2 AND to_plan = $3`,
            [subId, priced.book.version, plan]);
        }
        const claimed = await tx.query<{ event_id: string }>(
          `INSERT INTO stripe_events (event_id, event_type, workspace_id, applied, credits)
                VALUES ($1, $2, $3::uuid, 'plan', 0)
           ON CONFLICT (event_id) DO NOTHING
             RETURNING event_id`,
          [eventId, eventType, workspaceId],
        );
        if (claimed.length === 0) throw new AlreadyApplied();
      });
      return { status: 200, body: { ok: true, applied: 'plan', credits: 0 } };
    } catch (error) {
      if (error instanceof AlreadyApplied) {
        return { status: 200, body: { ok: true, duplicate: true } };
      }
      return { status: 500, body: { error: 'not_applied', detail: String(error) } };
    }
  }

  // 0255: a session carrying one of our promo reservations is priced against it.
  const promoRef = ((object as { metadata?: Record<string, unknown> }).metadata ?? {}).cvl_promo_redemption;
  let reserved: ReservedDiscount | null = null;
  if (promoRef !== undefined) {
    reserved = typeof promoRef === 'string' && UUID_RE.test(promoRef) ? await reservedDiscount(store, promoRef) : null;
    if (reserved === null) {
      return { status: 200, body: { ok: true, ignored: eventType, reason: 'the session names a promo reservation we do not hold' } };
    }
  }
  const sessionMeta = ((object as { metadata?: Record<string, unknown> }).metadata ?? {}) as Record<string, unknown>;
  // A4 (R7 A): the promo the session names must be the one its reservation is for.
  if (reserved !== null && sessionMeta.cvl_promo_id !== undefined && sessionMeta.cvl_promo_id !== reserved.promoId) {
    return { status: 200, body: { ok: true, ignored: eventType, reason: 'the session names a promo its reservation is not for' } };
  }
  const priced = await bookFor(store, sessionMeta);
  if (!priced.ok) {
    return { status: 200, body: { ok: true, ignored: eventType, reason: priced.reason } };
  }
  const read = readCompletedSession(
    object as Record<string, unknown>,
    reserved === null ? null : { percentOff: reserved.percentOff, couponId: reserved.stripeCouponId },
    priced.book,
  );
  if (!read.ok) {
    /**
     * A SESSION WE CANNOT ACT ON IS ACKNOWLEDGED, NOT RETRIED. Every reason
     * here is permanent — an unpaid session stays unpaid, a session for
     * somebody else's product stays somebody else's — so a non-2xx would buy
     * three days of retries that cannot succeed. The reason is returned so it
     * is visible in Stripe's own delivery log, which is where a human looking
     * for "why did that payment not land" will actually be.
     */
    return { status: 200, body: { ok: true, ignored: eventType, reason: read.reason } };
  }
  const { workspaceId, purchase, actorUserId, customerId } = read.session;

  // Every ledger period is a UTC month (admin A2, decisions §6.2): the pool is
  // the billing account's and one account spans sites in different zones, so
  // the site's own clock must not decide which month a purchase lands in.
  const period = billingPeriod(now, 'UTC');

  try {
    const credits = await store.transaction(async (tx) => {
      let gained: number;
      // The customer id, when the session carries one, so the room can open
      // Stripe's billing page. Written inside the same transaction as the
      // grant: a purchase that posted credits but lost its customer would be
      // a room that cannot cancel what it just sold.
      if (customerId !== null) await setStripeCustomer(tx, workspaceId, customerId);
      if (purchase.kind === 'plan') {
        // THE TIER IS RECORDED ONLY HERE, and that is what makes a self-serve
        // plan change safe at last. Phase 6 refused to ship a plan-change route
        // because "a self-service write with no payment behind it hands any
        // owner the Agency entitlements for nothing". This write has a
        // Stripe-signed completed payment behind it and no HTTP route in front
        // of it — a client cannot reach it.
        await setWorkspacePlan(tx, workspaceId, purchase.plan, purchase.interval, purchase.visits);
        // CVL-588 S7: the monthly limit chosen at checkout (the top step, monthly) lands with the plan; an invalid one is ignored.
        const limit = limitFromMetadata(sessionMeta.cvl_monthly_limit, purchase);
        if (limit !== null) await setAutoScaleCap(tx as never, workspaceId, limit);
        // A4: the account is now priced at the version it just paid at.
        await pinVersion(tx, workspaceId, priced.book);
        const subId = (object as { subscription?: unknown }).subscription;
        await recordSubscription(tx, workspaceId, typeof subId === 'string' ? subId : null, eventAt ?? now);
        const granted = await grantMonthlyCredits(tx, workspaceId, period);
        if (!granted.granted && granted.reason === 'unknown_workspace') {
          throw new Error(`stripe webhook: ${workspaceId} is not a workspace`);
        }
        // `already_granted` is a real answer and it is zero — an upgrade inside
        // a month that has already been funded. 0135's header argues it.
        gained = granted.granted ? granted.credits : 0;
      } else {
        const posted = await recordTopUpIn(tx, {
          workspaceId,
          period,
          packs: purchase.packs,
          actorUserId,
          // The owner pressed a button. Not the automatic ceiling firing.
          action: 'credit-topup',
        });
        gained = posted.credits;
      }

      if (reserved !== null) {
        const sessionId = (object as { id?: unknown }).id;
        await confirmCheckoutRedemption(tx, {
          redemptionId: reserved.redemptionId, sessionId: typeof sessionId === 'string' ? sessionId : null, now,
        });
      }

      const claimed = await tx.query<{ event_id: string }>(
        `INSERT INTO stripe_events (event_id, event_type, workspace_id, applied, credits)
              VALUES ($1, $2, $3::uuid, $4, $5::bigint)
         ON CONFLICT (event_id) DO NOTHING
           RETURNING event_id`,
        [eventId, eventType, workspaceId, purchase.kind, gained],
      );
      // ZERO ROWS MEANS THIS EVENT HAS ALREADY BEEN APPLIED. Throwing rolls the
      // work above back; returning would commit it a second time.
      if (claimed.length === 0) throw new AlreadyApplied();
      // The receipt, in the same transaction: no credits without it, no receipt without them.
      await recordPayment(tx, {
        eventId, workspaceId, purchase, credits: gained, session: object as Record<string, unknown>, paidAt: eventAt ?? now,
      });
      return gained;
    });

    return { status: 200, body: { ok: true, applied: purchase.kind, credits } };
  } catch (error) {
    if (error instanceof AlreadyApplied) {
      return { status: 200, body: { ok: true, duplicate: true } };
    }
    /**
     * 500, SO STRIPE RETRIES AND THE OWNER SEES A FAILED DELIVERY. Somebody has
     * paid and the credits are not posted; the transaction rolled back, so
     * nothing is half-done, and the loudest available signal is the right one.
     * A 200 here would leave a paid customer with nothing and no trace of it
     * anywhere a person looks.
     */
    return { status: 500, body: { error: 'not_applied', detail: String(error) } };
  }
}
