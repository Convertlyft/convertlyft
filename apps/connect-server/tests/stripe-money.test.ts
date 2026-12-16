import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { PLANS, TOPUP_CREDITS_PER_PACK, TOPUP_USD_PER_PACK } from '../../../packages/db/src/plans.ts';
import { stripeEnv } from '../lib/stripe-env.ts';
import { handleStripeWebhook, signStripePayload } from '../lib/stripe-webhook.ts';
import { proposalFor, readMoneyEvent } from '../lib/stripe-money.ts';

/**
 * Admin A5 (migration 0257; decisions doc §5 Revenue, §6.3 Refunds, R13 A): what money
 * the webhook saw. A completed Checkout leaves a `payments` row in the same transaction
 * as its credits; a refund or a dispute is recorded append-only with a prefilled
 * proposal, and NOTHING moves credits or the plan. Payloads are the shapes Stripe
 * documents (Charge for charge.refunded, Dispute for charge.dispute.*), signed with a
 * local secret as in stripe-webhook.test.ts.
 */

const TEST_WHSEC = 'whsec_localonly_0000000000000000';
const STRIPE = stripeEnv({ CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: TEST_WHSEC });

let db: ConvertlyftDb;
let store: PgDriver;
let ws: string;
let n = 0;
const id = (p: string) => `${p}_${Date.now()}_${(n += 1)}`;

const deliver = (event: unknown) => {
  // CVL-400 row 28: Stripe stamps every event with its mode; fixtures are sandbox events.
  const raw = JSON.stringify({ livemode: false, ...(event as object) });
  return handleStripeWebhook({ store, stripe: STRIPE, raw, signature: signStripePayload(raw, TEST_WHSEC, Date.now()) });
};

const topupSession = (eventId: string, pi: string, packs = 2) => ({
  id: eventId, type: 'checkout.session.completed', created: Math.floor(Date.now() / 1000),
  data: { object: {
    id: id('cs_test'), object: 'checkout.session', mode: 'payment', payment_status: 'paid',
    amount_subtotal: packs * TOPUP_USD_PER_PACK * 100, amount_total: packs * TOPUP_USD_PER_PACK * 100,
    total_details: { amount_discount: 0 }, currency: 'usd', livemode: false, payment_intent: pi, customer: null,
    metadata: { workspace_id: ws, cvl_kind: 'topup', cvl_packs: String(packs) },
  } },
});

const refund = (eventId: string, pi: string | null, amountRefunded: number, extra: Record<string, unknown> = {}) => ({
  id: eventId, type: 'charge.refunded',
  data: { object: { id: id('ch'), object: 'charge', payment_intent: pi, amount: 1000, amount_refunded: amountRefunded,
    refunded: false, currency: 'usd', livemode: false, metadata: {}, ...extra } },
});

const dispute = (eventId: string, type: string, pi: string, status: string) => ({
  id: eventId, type,
  data: { object: { id: 'dp_fixture', object: 'dispute', charge: 'ch_fixture', payment_intent: pi, amount: 1000,
    currency: 'usd', status, livemode: false } },
});

const ledgerSum = async () => Number((await store.query<{ s: string }>(
  'select coalesce(sum(amount), 0)::text s from credit_ledger where workspace_id = $1', [ws]))[0]!.s);

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  store = db.rawDriver() as unknown as PgDriver;
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  ws = (await db.createWorkspace('money shop', 'https://money.example')).workspace_id;
});

describe('a completed Checkout leaves its receipt', () => {
  it('writes one payments row with Stripe\'s figures and ids, in the credits\' transaction, once', async () => {
    const evt = id('evt');
    const pi = id('pi');
    expect((await deliver(topupSession(evt, pi))).status).toBe(200);
    expect((await deliver(topupSession(evt, pi))).body).toEqual({ ok: true, duplicate: true });
    const rows = await store.query(
      `select kind, credits::int, subtotal_cents::int, discount_cents::int, total_cents::int, currency, livemode,
              stripe_payment_intent, refunded_cents::int, disputed from payments where workspace_id = $1`, [ws]);
    expect(rows).toEqual([{
      kind: 'topup', credits: 2 * TOPUP_CREDITS_PER_PACK, subtotal_cents: 2 * TOPUP_USD_PER_PACK * 100, discount_cents: 0,
      total_cents: 2 * TOPUP_USD_PER_PACK * 100, currency: 'usd', livemode: false, stripe_payment_intent: pi,
      refunded_cents: 0, disputed: false,
    }]);
  });

  it('a plan purchase records the tier and interval; a figure Stripe did not send stays NULL, never 0', async () => {
    const evt = id('evt');
    await deliver({ id: evt, type: 'checkout.session.completed', data: { object: {
      id: id('cs'), mode: 'subscription', payment_status: 'paid', amount_total: PLANS.pro.priceUsdMonthly * 100,
      currency: 'usd', livemode: false, subscription: 'sub_x', invoice: 'in_x',
      metadata: { workspace_id: ws, cvl_kind: 'plan', cvl_plan: 'pro', cvl_interval: 'month' } } } });
    const [row] = await store.query('select kind, plan, plan_interval, subtotal_cents, discount_cents, stripe_subscription, stripe_invoice from payments where stripe_event_id = $1', [evt]);
    expect(row).toEqual({ kind: 'plan', plan: 'pro', plan_interval: 'month', subtotal_cents: null, discount_cents: null,
      stripe_subscription: 'sub_x', stripe_invoice: 'in_x' });
  });

  it('a session the webhook refuses leaves no payment', async () => {
    const evt = id('evt');
    const bad = topupSession(evt, id('pi'));
    (bad.data.object as Record<string, unknown>).amount_total = 1;
    await deliver(bad);
    expect(await store.query('select 1 from payments where stripe_event_id = $1', [evt])).toEqual([]);
  });
});

describe('a refund is recorded with a proposal, and nothing else moves (R13 A)', () => {
  it('maps the refund to its payment by payment_intent, flags the payment, proposes a proportional clawback', async () => {
    const pi = id('pi');
    await deliver(topupSession(id('evt'), pi));
    const before = await ledgerSum();
    const half = TOPUP_USD_PER_PACK * 100; // one of two packs
    const evt = id('evt');
    const out = await deliver(refund(evt, pi, half));
    expect(out).toMatchObject({ status: 200, body: { ok: true, recorded: 'refund', proposal: expect.any(String) } });
    expect(await ledgerSum()).toBe(before);
    const [me] = await store.query('select workspace_id, payment_id is not null matched, amount_cents::int, status from stripe_money_events where event_id = $1', [evt]);
    expect(me).toEqual({ workspace_id: ws, matched: true, amount_cents: half, status: 'partially_refunded' });
    const [p] = await store.query<{ kind: string; status: string; alert_status: string; prefill: Record<string, unknown> }>(
      'select kind, status, alert_status, prefill from admin_money_proposals where money_event_id = $1', [evt]);
    expect(p).toMatchObject({ kind: 'clawback', status: 'open', alert_status: 'pending' });
    expect(p!.prefill).toMatchObject({ reason: 'refund', amount_back_cents: half, credits_granted: 2 * TOPUP_CREDITS_PER_PACK, clawback_credits: TOPUP_CREDITS_PER_PACK });
    expect((await store.query<{ r: number }>('select refunded_cents::int r from payments where stripe_payment_intent = $1', [pi]))[0]!.r).toBe(half);
  });

  it('a second partial refund proposes only what is new (amount_refunded is a running total); a redelivery does nothing', async () => {
    const pi = id('pi');
    await deliver(topupSession(id('evt'), pi));
    await deliver(refund(id('evt'), pi, 300));
    const evt = id('evt');
    await deliver(refund(evt, pi, 500));
    const [p] = await store.query<{ prefill: { amount_back_cents: number } }>('select prefill from admin_money_proposals where money_event_id = $1', [evt]);
    expect(p!.prefill.amount_back_cents).toBe(200);
    expect((await deliver(refund(evt, pi, 500))).body).toEqual({ ok: true, duplicate: true });
    expect(await store.query('select 1 from admin_money_proposals where money_event_id = $1', [evt])).toHaveLength(1);
  });

  it('a refund nothing maps is still recorded, with null ids and a review proposal', async () => {
    const evt = id('evt');
    expect((await deliver(refund(evt, null, 700))).status).toBe(200);
    const [me] = await store.query('select billing_account_id, workspace_id, payment_id from stripe_money_events where event_id = $1', [evt]);
    expect(me).toEqual({ billing_account_id: null, workspace_id: null, payment_id: null });
    expect((await store.query<{ kind: string }>('select kind from admin_money_proposals where money_event_id = $1', [evt]))[0]!.kind).toBe('review');
  });

  it('a refund on a top-up maps by the payment intent metadata when no payment row matches', async () => {
    const evt = id('evt');
    await deliver(refund(evt, id('pi_unknown'), 500, { metadata: { workspace_id: ws } }));
    const [me] = await store.query('select workspace_id from stripe_money_events where event_id = $1', [evt]);
    expect(me).toEqual({ workspace_id: ws });
  });
});

describe('a dispute is recorded; only the opening proposes', () => {
  it('created → proposal and the payment flagged; updated/closed → recorded and the status follows', async () => {
    const pi = id('pi');
    await deliver({ ...topupSession(id('evt'), pi, 1) });
    const opened = id('evt');
    await deliver(dispute(opened, 'charge.dispute.created', pi, 'needs_response'));
    await deliver(dispute(id('evt'), 'charge.dispute.closed', pi, 'lost'));
    const proposals = await store.query<{ kind: string }>(
      `select p.kind from admin_money_proposals p join stripe_money_events e on e.event_id = p.money_event_id where e.payment_intent = $1`, [pi]);
    expect(proposals).toEqual([{ kind: 'clawback' }]);
    expect((await store.query('select disputed, dispute_status from payments where stripe_payment_intent = $1', [pi]))[0])
      .toEqual({ disputed: true, dispute_status: 'lost' });
    expect(await store.query('select 1 from stripe_money_events where payment_intent = $1', [pi])).toHaveLength(2);
  });
});

describe('the pure readers', () => {
  it('read a Charge and a Dispute the way Stripe documents them', () => {
    expect(readMoneyEvent('charge.refunded', { id: 'ch_1', payment_intent: { id: 'pi_1' }, amount_refunded: 50, refunded: true, currency: 'USD', livemode: true, customer: 'cus_1' }))
      .toMatchObject({ kind: 'refund', charge: 'ch_1', paymentIntent: 'pi_1', amountCents: 50, status: 'refunded', currency: 'usd', livemode: true, customer: 'cus_1' });
    expect(readMoneyEvent('charge.dispute.created', { id: 'dp_1', charge: 'ch_1', payment_intent: 'pi_1', amount: 70, status: 'warning_needs_response' }))
      .toMatchObject({ kind: 'dispute', dispute: 'dp_1', charge: 'ch_1', amountCents: 70, status: 'warning_needs_response' });
  });

  it('a plan refund proposes a downgrade to Free with the plan grant\'s credits scaled by the refunded share', () => {
    const p = proposalFor(readMoneyEvent('charge.refunded', { amount_refunded: 4900 }),
      { id: 'x', billing_account_id: null, workspace_id: null, kind: 'plan', total_cents: '4900', credits: '1000', refunded_cents: '0', currency: 'usd' }, 4900);
    expect(p).toEqual({ kind: 'downgrade', prefill: expect.objectContaining({ downgrade_to: 'free', clawback_credits: 1000 }) });
  });
});
