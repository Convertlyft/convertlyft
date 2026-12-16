import type { PgDriver } from './connections-store.ts';
import type { Purchase } from './stripe-client.ts';

/**
 * WHAT MONEY THE WEBHOOK SAW (admin module A5, migration 0257; decisions doc §5
 * "Revenue", §6.3 "Refunds/disputes", R13 A).
 *
 * `payments` — one row per completed Checkout, written INSIDE the transaction that
 * posts its credits and claims the event (stripe-webhook.ts), so a payment the
 * ledger acted on always has its receipt and a rolled-back one never does. It keeps
 * Stripe's own figures (subtotal, discount, total, currency, livemode) and the ids a
 * later refund or dispute is matched by. A missing figure is stored as NULL, never 0.
 *
 * `stripe_money_events` — every refund and dispute event, append-only, with the
 * account ids left NULL when nothing maps it (a refund we cannot place is still a
 * refund). `admin_money_proposals` — for a refund and a newly opened dispute, a
 * prefilled "linked clawback" (top-up) or "downgrade" (plan) the owner confirms or
 * dismisses in admin. NOTHING HERE MOVES CREDITS OR CHANGES A PLAN: R13 A is
 * "record, alert, owner confirms". `alert_status = 'pending'` is what A8's Telegram
 * alert picks up.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const str = (v: unknown, max = 255): string | null => (typeof v === 'string' && v.length > 0 ? v.slice(0, max) : null);
const cents = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
/** Stripe sends an id string, or the expanded object carrying one. */
const idOf = (v: unknown): string | null => str(v) ?? (v && typeof v === 'object' ? str((v as { id?: unknown }).id) : null);

/** The receipt row of a completed Checkout Session. Runs on the webhook's transaction. */
export async function recordPayment(
  tx: PgDriver,
  input: {
    eventId: string;
    workspaceId: string;
    purchase: Purchase;
    credits: number;
    session: Record<string, unknown>;
    paidAt: Date;
  },
): Promise<void> {
  const s = input.session;
  const discount = cents((s.total_details as { amount_discount?: unknown } | undefined)?.amount_discount);
  const p = input.purchase;
  await tx.query(
    `INSERT INTO payments (billing_account_id, workspace_id, stripe_event_id, stripe_checkout_session,
                          stripe_payment_intent, stripe_invoice, stripe_subscription, stripe_customer,
                          kind, plan, plan_interval, credits, subtotal_cents, discount_cents, total_cents,
                          currency, livemode, paid_at)
     SELECT w.billing_account_id, w.id, $1, $3, $4, $5, $6, $7, $8, $9, $10, $11::bigint, $12::bigint, $13::bigint,
            $14::bigint, $15, $16, $17
       FROM workspaces w WHERE w.id = $2::uuid
     ON CONFLICT DO NOTHING`,
    [
      input.eventId, input.workspaceId, idOf(s.id), idOf(s.payment_intent), idOf(s.invoice), idOf(s.subscription),
      idOf(s.customer), p.kind, p.kind === 'plan' ? p.plan : null, p.kind === 'plan' ? p.interval : null,
      input.credits, cents(s.amount_subtotal), discount, cents(s.amount_total) ?? 0,
      (str(s.currency, 3) ?? 'usd').toLowerCase(), s.livemode === true, input.paidAt.toISOString(),
    ],
  );
}

export const MONEY_EVENT_TYPES = [
  'charge.refunded',
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.dispute.closed',
  'charge.dispute.funds_withdrawn',
  'charge.dispute.funds_reinstated',
] as const;

export function isMoneyEvent(type: string): boolean {
  return (MONEY_EVENT_TYPES as readonly string[]).includes(type);
}

export interface MoneyEvent {
  readonly kind: 'refund' | 'dispute';
  readonly paymentIntent: string | null;
  readonly charge: string | null;
  readonly dispute: string | null;
  /** refund: Stripe's running `amount_refunded`; dispute: the disputed amount. */
  readonly amountCents: number | null;
  readonly currency: string | null;
  readonly status: string | null;
  readonly livemode: boolean | null;
  readonly workspaceHint: string | null;
  readonly customer: string | null;
}

/** The fields we keep from a Charge (charge.refunded) or a Dispute (charge.dispute.*). */
export function readMoneyEvent(type: string, object: Record<string, unknown>): MoneyEvent {
  const metadata = (object.metadata ?? {}) as Record<string, unknown>;
  const hint = typeof metadata.workspace_id === 'string' && UUID_RE.test(metadata.workspace_id) ? metadata.workspace_id : null;
  const livemode = typeof object.livemode === 'boolean' ? object.livemode : null;
  const currency = str(object.currency, 3)?.toLowerCase() ?? null;
  if (type === 'charge.refunded') {
    return {
      kind: 'refund', paymentIntent: idOf(object.payment_intent), charge: idOf(object.id), dispute: null,
      amountCents: cents(object.amount_refunded), currency, livemode, workspaceHint: hint, customer: idOf(object.customer),
      status: object.refunded === true ? 'refunded' : 'partially_refunded',
    };
  }
  return {
    kind: 'dispute', paymentIntent: idOf(object.payment_intent), charge: idOf(object.charge), dispute: idOf(object.id),
    amountCents: cents(object.amount), currency, livemode, workspaceHint: hint, customer: null, status: str(object.status, 40),
  };
}

interface PaymentRow {
  id: string;
  billing_account_id: string | null;
  workspace_id: string | null;
  kind: 'plan' | 'topup';
  total_cents: string;
  credits: string;
  refunded_cents: string;
  currency: string;
}

/** Which account a money event belongs to: the stored payment, else the metadata, else the customer. */
async function placeEvent(tx: PgDriver, ev: MoneyEvent) {
  if (ev.paymentIntent) {
    const [pay] = await tx.query<PaymentRow>(
      `SELECT id, billing_account_id, workspace_id, kind, total_cents::text, credits::text, refunded_cents::text, currency
         FROM payments WHERE stripe_payment_intent = $1 FOR UPDATE`, [ev.paymentIntent]);
    if (pay) return { payment: pay, billingAccountId: pay.billing_account_id, workspaceId: pay.workspace_id };
  }
  if (ev.workspaceHint) {
    const [w] = await tx.query<{ id: string; billing_account_id: string | null }>(
      'SELECT id, billing_account_id FROM workspaces WHERE id = $1::uuid', [ev.workspaceHint]);
    if (w) return { payment: null, billingAccountId: w.billing_account_id, workspaceId: w.id };
  }
  if (ev.customer) {
    const [a] = await tx.query<{ id: string }>('SELECT id FROM billing_accounts WHERE stripe_customer_id = $1 LIMIT 1', [ev.customer]);
    if (a) return { payment: null, billingAccountId: a.id, workspaceId: null };
  }
  return { payment: null, billingAccountId: null, workspaceId: null };
}

/**
 * The proposal the owner sees, prefilled from what the data proves: the payment's own
 * credits, scaled by the share of its total that came back. Not a decision.
 */
export function proposalFor(ev: MoneyEvent, payment: PaymentRow | null, newlyBackCents: number) {
  if (!payment) return { kind: 'review' as const, prefill: { reason: ev.kind, amount_cents: newlyBackCents, currency: ev.currency, matched_payment: false } };
  const total = Number(payment.total_cents);
  const credits = Number(payment.credits);
  const share = total > 0 ? Math.min(newlyBackCents, total) / total : 0;
  return {
    kind: payment.kind === 'plan' ? ('downgrade' as const) : ('clawback' as const),
    prefill: {
      reason: ev.kind,
      matched_payment: true,
      payment_kind: payment.kind,
      payment_total_cents: total,
      amount_back_cents: newlyBackCents,
      currency: payment.currency,
      credits_granted: credits,
      clawback_credits: Math.floor(credits * share),
      // A lapsed subscription returns to Free (stripe-webhook.ts customer.subscription.deleted).
      ...(payment.kind === 'plan' ? { downgrade_to: 'free' } : {}),
    },
  };
}

/** Thrown to roll back when the event id is already recorded. */
class Duplicate extends Error {}

export async function applyMoneyEvent(
  store: PgDriver,
  input: { eventId: string; eventType: string; object: Record<string, unknown> },
): Promise<{ status: number; body: unknown }> {
  const ev = readMoneyEvent(input.eventType, input.object);
  try {
    const out = await store.transaction(async (tx) => {
      const place = await placeEvent(tx, ev);
      const claimed = await tx.query<{ event_id: string }>(
        `INSERT INTO stripe_money_events (event_id, event_type, billing_account_id, workspace_id, payment_id,
                                          payment_intent, charge, dispute, amount_cents, currency, status, livemode)
         VALUES ($1, $2, $3::uuid, $4::uuid, $5::uuid, $6, $7, $8, $9::bigint, $10, $11, $12)
         ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
        [input.eventId, input.eventType, place.billingAccountId, place.workspaceId, place.payment?.id ?? null,
          ev.paymentIntent, ev.charge, ev.dispute, ev.amountCents, ev.currency, ev.status, ev.livemode]);
      if (claimed.length === 0) throw new Duplicate();

      let newlyBack = 0;
      let propose = false;
      if (ev.kind === 'refund') {
        // amount_refunded is a running total: only what is new since the last refund counts.
        newlyBack = Math.max(0, (ev.amountCents ?? 0) - Number(place.payment?.refunded_cents ?? 0));
        propose = newlyBack > 0;
        if (place.payment) {
          await tx.query('UPDATE payments SET refunded_cents = greatest(refunded_cents, $2::bigint) WHERE id = $1::uuid',
            [place.payment.id, ev.amountCents ?? 0]);
        }
      } else {
        newlyBack = ev.amountCents ?? 0;
        propose = input.eventType === 'charge.dispute.created';
        if (place.payment) {
          await tx.query('UPDATE payments SET disputed = true, dispute_status = $2 WHERE id = $1::uuid', [place.payment.id, ev.status]);
        }
      }
      if (!propose) return { recorded: ev.kind, proposal: null };
      const p = proposalFor(ev, place.payment, newlyBack);
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO admin_money_proposals (money_event_id, billing_account_id, workspace_id, payment_id, kind, prefill)
         VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6::jsonb) RETURNING id`,
        [input.eventId, place.billingAccountId, place.workspaceId, place.payment?.id ?? null, p.kind, JSON.stringify(p.prefill)]);
      return { recorded: ev.kind, proposal: row?.id ?? null };
    });
    return { status: 200, body: { ok: true, ...out } };
  } catch (error) {
    if (error instanceof Duplicate) return { status: 200, body: { ok: true, duplicate: true } };
    // 500 so Stripe retries: a refund we failed to record must not vanish quietly.
    return { status: 500, body: { error: 'not_recorded', detail: String(error) } };
  }
}
