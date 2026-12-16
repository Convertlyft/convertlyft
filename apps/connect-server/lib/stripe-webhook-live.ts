import type { PgDriver } from './connections-store.ts';
import { stripeCall } from './stripe-client.ts';
import type { StripeEnv } from './stripe-env.ts';
import { clearPaymentFailed, markPaymentFailed, recordPeriodEnd, recordSubscriptionPeriod } from '../../../packages/db/src/workspace-plan.ts';
import { EXTRA_VISITS_INVOICE_KIND } from '../../../packages/db/src/pricing-v2.ts';

/**
 * STRIPE LIVE (pricing spec step 5) — the readers the webhook gained when the
 * subscription's NEXT MOVE started being kept on file (0270): the period end
 * and the cancel flag off a subscription object, and a paid invoice (the
 * renewal) — and the 0270 events applied: a paid invoice, a failed one, a new
 * subscription. The shapes are the ones Stripe's current API answered
 * with when probed in test mode on 2026-10-12:
 *
 *   subscription.items.data[0].current_period_end   (top-level before 2025-03-31)
 *   invoice.parent.subscription_details.{subscription, metadata}
 *                                                    (invoice.subscription_details before)
 *   invoice.lines.data[0].period.end                 the service period the payment bought
 *
 * A RENEWAL MOVES NO CREDITS. The monthly refill (`billing-refill.ts`) grants
 * the period off the plan on file, once; `invoice.paid` only records when the
 * next period ends and that the card is good again.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const unixDate = (v: unknown): Date | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? new Date(v * 1000) : null);

export interface SubscriptionPeriod {
  readonly workspaceId: string;
  readonly periodEnd: Date | null;
  readonly cancelAtPeriodEnd: boolean;
}

/** The workspace, the period end and the cancel flag on a subscription object; null when it is not ours. */
export function readSubscriptionPeriod(object: Record<string, unknown>): SubscriptionPeriod | null {
  const metadata = (object.metadata ?? {}) as Record<string, unknown>;
  const workspaceId = metadata.workspace_id;
  if (typeof workspaceId !== 'string' || !UUID_RE.test(workspaceId)) return null;
  const item = (object.items as { data?: Array<Record<string, unknown>> } | undefined)?.data?.[0];
  const periodEnd = unixDate(item?.current_period_end) ?? unixDate(object.current_period_end);
  return { workspaceId, periodEnd, cancelAtPeriodEnd: object.cancel_at_period_end === true };
}

/** `invoice.paid`: whose subscription (and which), and when the period it paid for ends. */
export function readPaidInvoice(
  object: Record<string, unknown>,
): { ok: true; workspaceId: string; subscriptionId: string | null; periodEnd: Date | null; created: Date | null; invoiceId: string | null } | { ok: false; reason: string } {
  const parent = (object.parent ?? {}) as { subscription_details?: { subscription?: unknown; metadata?: Record<string, unknown> } };
  const legacy = object.subscription_details as { metadata?: Record<string, unknown> } | undefined;
  // Q43: a pack's post-purchase invoice (Checkout `invoice_creation`) belongs to
  // no subscription. It names the workspace in its OWN metadata, but the payment
  // it documents was granted and receipted by `checkout.session.completed`;
  // read here it would be a renewal that is not one. Refused by shape, first.
  if (parent.subscription_details === undefined && legacy === undefined && typeof object.subscription !== 'string') {
    return { ok: false, reason: 'one_off_invoice' };
  }
  const workspaceId = (parent.subscription_details?.metadata ?? legacy?.metadata ?? {}).workspace_id;
  if (typeof workspaceId !== 'string' || !UUID_RE.test(workspaceId)) {
    return { ok: false, reason: 'no workspace on the invoice' };
  }
  const sub = parent.subscription_details?.subscription ?? object.subscription;
  const line = (object.lines as { data?: Array<{ period?: { end?: unknown } }> } | undefined)?.data?.[0];
  return { ok: true, workspaceId, subscriptionId: typeof sub === 'string' ? sub : null, periodEnd: unixDate(line?.period?.end), created: unixDate(object.created), invoiceId: typeof object.id === 'string' ? object.id : null };
}

/**
 * CVL-400 row 10 (0446): remember the newest paid invoice (its `created`, and its id for a tie).
 * Every right-hand side reads the row as it was, so the id moves only with a newer-or-equal date.
 */
const RECORD_PAID = `UPDATE billing_accounts
    SET last_paid_invoice_id = CASE WHEN $2::timestamptz IS NOT NULL AND (last_paid_invoice_created IS NULL OR $2::timestamptz >= last_paid_invoice_created) THEN $3 ELSE last_paid_invoice_id END,
        last_paid_invoice_created = greatest(last_paid_invoice_created, $2::timestamptz)
  WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`;

/** Thrown to roll the transaction back when the event id was claimed already. */
class AlreadyApplied extends Error {}

/**
 * A paid invoice: the period end on file, the failure clock cleared, a
 * `renewal` marker — in one transaction, claimed last, exactly as every other
 * event the webhook applies (the header of `stripe-webhook.ts` argues why).
 */
export async function applyPaidInvoice(
  store: PgDriver,
  event: { id: string; type: string },
  paid: { workspaceId: string; subscriptionId: string | null; periodEnd: Date | null; created?: Date | null; invoiceId?: string | null },
): Promise<{ status: number; body: unknown }> {
  // SEC-06, the same rule as a deletion: an invoice of a subscription that is
  // not the one on file (an older one, paid late) must not clear a current
  // failure or move the period of the current one.
  const [onFile] = await store.query<{ sub: string | null }>(
    'SELECT a.stripe_subscription_id AS sub FROM workspaces w JOIN billing_accounts a ON a.id = w.billing_account_id WHERE w.id = $1',
    [paid.workspaceId],
  );
  if (onFile?.sub && paid.subscriptionId && onFile.sub !== paid.subscriptionId) {
    return { status: 200, body: { ok: true, ignored: event.type, reason: 'stale_subscription' } };
  }
  try {
    await store.transaction(async (tx) => {
      if (paid.periodEnd !== null) await recordPeriodEnd(tx, paid.workspaceId, paid.periodEnd);
      // CVL-400 row 10 (0446): the newest paid invoice is remembered, and a late paid event for an
      // invoice OLDER than the newest failed one does not clear that failure. Under the row lock.
      const created = paid.created ?? null;
      const [acct] = await tx.query<{ failed: string | null }>(
        `${RECORD_PAID} RETURNING failed_invoice_created::text AS failed`,
        [paid.workspaceId, created?.toISOString() ?? null, paid.invoiceId ?? null]);
      if (created === null || acct?.failed == null || created.getTime() >= Date.parse(acct.failed)) {
        await clearPaymentFailed(tx, paid.workspaceId);
        await tx.exec('UPDATE billing_accounts SET failed_invoice_created = NULL WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [paid.workspaceId]);
      }
      const claimed = await tx.query<{ event_id: string }>(
        `INSERT INTO stripe_events (event_id, event_type, workspace_id, applied, credits)
              VALUES ($1, $2, $3::uuid, 'renewal', 0)
         ON CONFLICT (event_id) DO NOTHING
           RETURNING event_id`,
        [event.id, event.type, paid.workspaceId],
      );
      if (claimed.length === 0) throw new AlreadyApplied();
    });
    return { status: 200, body: { ok: true, applied: 'renewal' } };
  } catch (error) {
    if (error instanceof AlreadyApplied) return { status: 200, body: { ok: true, duplicate: true } };
    return { status: 500, body: { error: 'not_applied', detail: String(error) } };
  }
}

/**
 * `invoice.payment_failed` — a renewal or a change could not be charged. The
 * workspace is read from the subscription's metadata, which Stripe copies onto
 * the invoice: `parent.subscription_details` on current API versions,
 * `subscription_details` on older ones. Nothing changes on file — dunning
 * decides, and its end arrives as `customer.subscription.deleted` — the row
 * exists so the lifecycle sweep can tell the owner (0252).
 *
 * CVL-590 S6: the month's extra-visits invoice belongs to no subscription and names the site in its OWN metadata
 * (cvl_kind EXTRA_VISITS_INVOICE_KIND). Its failure takes the same path; any other one-off invoice is still ignored.
 */
export function readFailedInvoice(
  object: Record<string, unknown>,
): { ok: true; workspaceId: string; subscriptionId: string | null; invoiceId: string | null; created: Date | null; extraVisits: boolean } | { ok: false; reason: string } {
  const parent = (object.parent ?? {}) as { subscription_details?: { subscription?: unknown; metadata?: Record<string, unknown> } };
  const legacy = object.subscription_details as { metadata?: Record<string, unknown> } | undefined;
  const extraVisits = isExtraVisitsInvoice(object);
  const workspaceId = (parent.subscription_details?.metadata ?? legacy?.metadata ?? (extraVisits ? (object.metadata as Record<string, unknown>) : {})).workspace_id;
  if (typeof workspaceId !== 'string' || !UUID_RE.test(workspaceId)) {
    return { ok: false, reason: 'no workspace on the invoice' };
  }
  const sub = parent.subscription_details?.subscription ?? object.subscription;
  return { ok: true, workspaceId, subscriptionId: typeof sub === 'string' ? sub : null, invoiceId: typeof object.id === 'string' ? object.id : null, created: unixDate(object.created), extraVisits };
}

/** CVL-590 S6: the month's own extra-visits invoice: no subscription, our kind in its own metadata. */
export function isExtraVisitsInvoice(object: Record<string, unknown>): boolean {
  const parent = object.parent as { subscription_details?: unknown } | null | undefined;
  const own = object.metadata as Record<string, unknown> | null | undefined;
  return parent?.subscription_details === undefined && object.subscription_details === undefined
    && typeof object.subscription !== 'string' && own?.cvl_kind === EXTRA_VISITS_INVOICE_KIND;
}

/**
 * CVL-590 S6: the extra-visits invoice was paid. It clears the failure on file only when that failure is this invoice
 * (failed_invoice_created is its `created`); another invoice's failure stays armed. It is not the subscription's
 * renewal, so the order of paid invoices (RECORD_PAID) does not move. A redelivery finds nothing left to clear.
 * One failure is on file at a time; a renewal of the subscription still open on Stripe keeps the clock (review of
 * #1840 r2), whatever order the two failures arrived in, and the slot moves to that renewal so its own payment clears
 * the clock (r3: a renewal older than the slot never would).
 */
export async function applyPaidExtraVisits(
  store: PgDriver,
  event: { id: string; type: string },
  object: Record<string, unknown>,
  /** The route always passes Stripe; without it the subscription's open invoices are not asked. */
  ask?: { stripe: StripeEnv; fetchImpl: typeof fetch },
): Promise<{ status: number; body: unknown }> {
  const ws = (object.metadata as Record<string, unknown> | undefined)?.workspace_id;
  const created = unixDate(object.created);
  if (typeof ws !== 'string' || !UUID_RE.test(ws) || created === null) return { status: 200, body: { ok: true, ignored: event.type, reason: 'no workspace on the invoice' } };
  const [onFile] = await store.query<{ slot: string | null; sub: string | null }>(
    `SELECT a.failed_invoice_created::text AS slot, a.stripe_subscription_id AS sub
       FROM workspaces w JOIN billing_accounts a ON a.id = w.billing_account_id WHERE w.id = $1`,
    [ws],
  );
  if (!onFile?.slot || Date.parse(onFile.slot) !== created.getTime()) return { status: 200, body: { ok: true, ignored: event.type, reason: 'not_the_failure_on_file' } };
  // CVL-590 (review of #1840 r2): a renewal that failed too (its event applied after ours, so the slot is ours) is
  // still unpaid: Stripe is asked, outside any transaction, and an open invoice of the subscription keeps the clock.
  if (ask && onFile.sub) {
    const open = await stripeCall(ask.stripe, `/invoices?subscription=${encodeURIComponent(onFile.sub)}&status=open&limit=1`, { method: 'GET' }, ask.fetchImpl);
    if (!open.ok) return { status: 500, body: { error: 'not_applied', detail: 'stripe_unreachable: the open invoices could not be read; Stripe will redeliver' } };
    const [renewal] = (open.body.data as Array<{ created?: unknown }> | undefined) ?? [];
    if (renewal) {
      const at = unixDate(renewal.created);
      if (at) {
        await store.exec(
          `UPDATE billing_accounts SET failed_invoice_created = $2::timestamptz
            WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1) AND failed_invoice_created = $3::timestamptz`,
          [ws, at.toISOString(), created.toISOString()],
        );
      }
      return { status: 200, body: { ok: true, ignored: event.type, reason: 'renewal_unpaid' } };
    }
  }
  const cleared = await store.query<{ id: string }>(
    `UPDATE billing_accounts SET payment_failed_at = NULL, failed_invoice_created = NULL
      WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1) AND failed_invoice_created = $2::timestamptz RETURNING id`,
    [ws, created.toISOString()],
  );
  return cleared.length > 0
    ? { status: 200, body: { ok: true, applied: 'extra_visits_paid' } }
    : { status: 200, body: { ok: true, ignored: event.type, reason: 'not_the_failure_on_file' } };
}

/** Thrown to roll the failure back when Stripe says the invoice has since been settled. */
class Settled extends Error {}
/** CVL-400 review: the failure is for a subscription other than the one now on file. */
class StaleSubscription extends Error {}

/**
 * A failed payment: the marker (the sweep mails the owner) and the grace
 * clock (0270) — the EARLIEST failure of the run is kept, so a retry three
 * days later does not restart the seven days. Nothing else moves: dunning
 * ends in `customer.subscription.deleted`, by Stripe or by the billing sweep.
 *
 * A REDELIVERY ROLLS THE STAMP BACK. Stripe redelivers a failure that a paid
 * invoice has since cleared; letting the stamp commit would re-arm the grace
 * clock on a paid-up account and the sweep would end it (review 2026-10-12).
 */
export async function applyFailedInvoice(
  store: PgDriver,
  event: { id: string; type: string },
  object: Record<string, unknown>,
  at: Date,
  /** The route always passes Stripe; without it the invoice's current status is not asked. */
  ask?: { stripe: StripeEnv; fetchImpl: typeof fetch },
): Promise<{ status: number; body: unknown }> {
  const failed = readFailedInvoice(object);
  if (!failed.ok) return { status: 200, body: { ok: true, ignored: event.type, reason: failed.reason } };
  // CVL-400 (CON-756): a DIFFERENT failure event can be stale too. An older subscription's
  // invoice (SEC-06, as for a paid one), or a failure Stripe delivers after the same invoice
  // was paid (it does not promise order), would re-arm the clock on a paid-up account.
  const [pre] = await store.query<{ seen: boolean; paid: string | null }>(
    `SELECT EXISTS (SELECT 1 FROM stripe_events WHERE event_id = $2) AS seen, a.last_paid_invoice_created::text AS paid
       FROM workspaces w JOIN billing_accounts a ON a.id = w.billing_account_id WHERE w.id = $1`,
    [failed.workspaceId, event.id],
  );
  if (pre?.seen) return { status: 200, body: { ok: true, duplicate: true } };
  // CVL-400 row 10 (0446): the order of invoices is Stripe's `created`, stored on invoice.paid and
  // compared under the row lock below — no network call inside the transaction (the pool is one
  // connection). Only an account with nothing stored yet (paid before 0446) asks Stripe, once,
  // OUTSIDE the transaction; an unanswered ask is a 500 and Stripe redelivers. The clock is never
  // armed on an unknown.
  if (pre && pre.paid === null && ask && failed.subscriptionId) {
    // The newest paid invoice of this subscription, paid before 0446 so never recorded: backfilled
    // here (first touch), then judged under the lock like any other.
    const list = await stripeCall(ask.stripe, `/invoices?subscription=${encodeURIComponent(failed.subscriptionId)}&status=paid&limit=1`, { method: 'GET' }, ask.fetchImpl);
    if (!list.ok) return { status: 500, body: { error: 'not_applied', detail: 'stripe_unreachable: the paid invoices could not be read; Stripe will redeliver' } };
    const newest = (list.body.data as Array<{ id?: unknown; created?: unknown }> | undefined)?.[0];
    const at = unixDate(newest?.created);
    if (at) await store.exec(RECORD_PAID, [failed.workspaceId, at.toISOString(), typeof newest?.id === 'string' ? newest.id : null]);
  }
  // CVL-590 S6: an extra-visits invoice is always asked: no renewal's order can say it was settled.
  if (pre && (pre.paid === null || failed.extraVisits) && ask && failed.invoiceId) {
    // This invoice itself may be void (never paid, never owed): not a failure to act on.
    const now = await stripeCall(ask.stripe, `/invoices/${encodeURIComponent(failed.invoiceId)}`, { method: 'GET' }, ask.fetchImpl);
    if (!now.ok) return { status: 500, body: { error: 'not_applied', detail: 'stripe_unreachable: the invoice status could not be read; Stripe will redeliver' } };
    if (now.body.status === 'paid' || now.body.status === 'void') return { status: 200, body: { ok: true, ignored: event.type, reason: 'stale_failure' } };
  }
  try {
    await store.transaction(async (tx) => {
      const [onFile] = await tx.query<{ sub: string | null; paid: string | null; paid_id: string | null }>(
        `SELECT stripe_subscription_id AS sub, last_paid_invoice_created::text AS paid, last_paid_invoice_id AS paid_id FROM billing_accounts
          WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1) FOR UPDATE`,
        [failed.workspaceId],
      );
      // Read under the lock, so a subscription swapped in meanwhile is the one compared.
      if (onFile?.sub && failed.subscriptionId && onFile.sub !== failed.subscriptionId) throw new StaleSubscription();
      // An invoice created before the newest paid one (superseded by it), or that very invoice (paid
      // since). Another invoice tied on `created` arms: a real failure is never dropped on a tie.
      const paidAt = onFile?.paid ? Date.parse(onFile.paid) : null;
      if (!failed.extraVisits && paidAt !== null && failed.created && (failed.created.getTime() < paidAt || (failed.created.getTime() === paidAt && onFile?.paid_id === failed.invoiceId))) throw new Settled();
      // CVL-590 (review of #1840, H4 and r2): one failure is on file at a time. An extra-visits failure never takes the
      // place of one that is ARMED (an unpaid renewal), so paying it cannot clear the renewal's clock; a date left behind
      // with no clock armed (a deleted subscription's) is replaced, or paying would never clear the clock this arms.
      await tx.exec(
        failed.extraVisits
          ? `UPDATE billing_accounts SET failed_invoice_created =
                CASE WHEN payment_failed_at IS NOT NULL THEN coalesce(failed_invoice_created, $2::timestamptz) ELSE $2::timestamptz END
              WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`
          : `UPDATE billing_accounts SET failed_invoice_created = greatest(failed_invoice_created, $2::timestamptz)
              WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`,
        [failed.workspaceId, failed.created?.toISOString() ?? null]);
      await markPaymentFailed(tx, failed.workspaceId, at);
      const claimed = await tx.query<{ event_id: string }>(
        `INSERT INTO stripe_events (event_id, event_type, workspace_id, applied, credits)
              VALUES ($1, $2, $3::uuid, 'payment_failed', 0)
         ON CONFLICT (event_id) DO NOTHING
           RETURNING event_id`,
        [event.id, event.type, failed.workspaceId],
      );
      if (claimed.length === 0) throw new AlreadyApplied();
    });
    return { status: 200, body: { ok: true, applied: 'payment_failed' } };
  } catch (error) {
    if (error instanceof AlreadyApplied) return { status: 200, body: { ok: true, duplicate: true } };
    if (error instanceof StaleSubscription) return { status: 200, body: { ok: true, ignored: event.type, reason: 'stale_subscription' } };
    if (error instanceof Settled) return { status: 200, body: { ok: true, ignored: event.type, reason: 'stale_failure' } };
    return { status: 500, body: { error: 'not_applied', detail: String(error) } };
  }
}

/**
 * A new subscription (0270): only its period end and cancel flag land. The
 * tier and the first grant are the completed session's, which carries the
 * signed total; this event carries none and writes none.
 */
export async function applyCreatedSubscription(
  store: PgDriver,
  object: Record<string, unknown>,
): Promise<{ status: number; body: unknown }> {
  const period = readSubscriptionPeriod(object);
  if (period === null || object.status !== 'active') {
    return { status: 200, body: { ok: true, ignored: 'customer.subscription.created', reason: 'not an active subscription of ours' } };
  }
  await recordSubscriptionPeriod(store, period.workspaceId, period);
  return { status: 200, body: { ok: true, recorded: 'period' } };
}
