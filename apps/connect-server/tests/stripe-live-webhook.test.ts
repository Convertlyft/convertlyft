import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { PLANS } from '../../../packages/db/src/plans.ts';
import { getSubscriptionState, getWorkspacePlan, setPendingChange, setWorkspacePlan } from '../../../packages/db/src/workspace-plan.ts';
import { stripeEnv } from '../lib/stripe-env.ts';
import { handleStripeWebhook, signStripePayload } from '../lib/stripe-webhook.ts';

/**
 * STRIPE LIVE (spec step 5) — the webhook keeps the subscription's NEXT MOVE
 * on file beside the plan: the period end and the cancel flag from
 * `customer.subscription.created/updated`, the period end and a cleared
 * failure from `invoice.paid`, the failure clock from `invoice.payment_failed`,
 * and a clean slate from `customer.subscription.deleted`. The shapes are the
 * ones Stripe's current API answered with on 2026-10-12 (test mode, probed):
 * the period end sits on `items.data[0].current_period_end`; an invoice names
 * its subscription under `parent.subscription_details`; its period end is
 * `lines.data[0].period.end`. Older shapes are read too.
 */

const TEST_WHSEC = 'whsec_localonly_0000000000000000';
const STRIPE = stripeEnv({ CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: TEST_WHSEC });

let db: ConvertlyftDb;
let store: PgDriver;
let ws: string;

const PERIOD_END = 1794437743; // 2026-11-11T12:15:43Z
const iso = (s: number) => new Date(s * 1000).toISOString();

function subscriptionEvent(opts: {
  id: string;
  type: 'customer.subscription.created' | 'customer.subscription.updated';
  plan?: string;
  interval?: 'month' | 'year';
  visits?: number;
  amount?: number;
  status?: string;
  periodEnd?: number;
  topLevelPeriodEnd?: number;
  cancelAtPeriodEnd?: boolean;
  schedule?: string | null;
  created?: number;
}): string {
  const plan = opts.plan ?? 'pro';
  const interval = opts.interval ?? 'month';
  const metadata: Record<string, string> = { workspace_id: ws, cvl_kind: 'plan', cvl_plan: plan, cvl_interval: interval };
  if (opts.visits) metadata.cvl_visits = String(opts.visits);
  const item: Record<string, unknown> = {
    id: 'si_item',
    price: { unit_amount: opts.amount ?? PLANS.pro.priceUsdMonthly * 100, recurring: { interval } },
  };
  if (opts.periodEnd !== undefined) item.current_period_end = opts.periodEnd;
  return JSON.stringify({
    id: opts.id,
    object: 'event',
    type: opts.type,
    created: opts.created ?? Math.floor(Date.now() / 1000),
    data: {
      object: {
        id: 'sub_live',
        object: 'subscription',
        status: opts.status ?? 'active',
        cancel_at_period_end: opts.cancelAtPeriodEnd ?? false,
        schedule: opts.schedule ?? null,
        ...(opts.topLevelPeriodEnd !== undefined ? { current_period_end: opts.topLevelPeriodEnd } : {}),
        items: { data: [item] },
        metadata,
      },
    },
  });
}

function invoiceEvent(opts: {
  id: string;
  type: 'invoice.paid' | 'invoice.payment_failed';
  periodEnd?: number;
  billingReason?: string;
  legacyShape?: boolean;
  noWorkspace?: boolean;
  subscription?: string;
  created?: number;
  /** CVL-400 row 10: which invoice, and Stripe's `created` on it (default: the event's). */
  invoice?: string;
  invoiceCreated?: number;
}): string {
  const metadata = opts.noWorkspace ? {} : { workspace_id: ws, cvl_kind: 'plan', cvl_plan: 'pro', cvl_interval: 'month' };
  const details = { subscription: opts.subscription ?? 'sub_live', metadata };
  return JSON.stringify({
    id: opts.id,
    object: 'event',
    type: opts.type,
    created: opts.created ?? Math.floor(Date.now() / 1000),
    data: {
      object: {
        id: opts.invoice ?? 'in_live',
        object: 'invoice',
        created: opts.invoiceCreated ?? opts.created ?? Math.floor(Date.now() / 1000),
        status: opts.type === 'invoice.paid' ? 'paid' : 'open',
        billing_reason: opts.billingReason ?? 'subscription_cycle',
        amount_paid: opts.type === 'invoice.paid' ? PLANS.pro.priceUsdMonthly * 100 : 0,
        ...(opts.legacyShape ? { subscription: opts.subscription ?? 'sub_live', subscription_details: details } : { parent: { type: 'subscription_details', subscription_details: details } }),
        lines: { data: [{ period: { start: PERIOD_END - 30 * 86400, end: opts.periodEnd ?? PERIOD_END } }] },
      },
    },
  });
}

/** CVL-400 row 28: Stripe stamps every event with its mode, and the handler drops an unstamped one. Fixtures are sandbox events. */
function sandbox(raw: string): string {
  try { const e = JSON.parse(raw) as object; return 'livemode' in e ? raw : JSON.stringify({ livemode: false, ...e }); } catch { return raw; }
}

function deliver(raw: string, fetchImpl?: typeof fetch) {
  raw = sandbox(raw);
  const at = Date.now();
  return handleStripeWebhook({ store, stripe: STRIPE, raw, signature: signStripePayload(raw, TEST_WHSEC, at), now: new Date(at), fetchImpl });
}

/** Stripe, asked for the invoice's status now (CVL-400). */
const invoiceNow = (status: string, id = 'in_live', newestPaid: { id: string; created: number } | null = null) =>
  (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes('/v1/invoices?subscription=')) return new Response(JSON.stringify({ data: newestPaid ? [newestPaid] : [] }), { status: 200 });
    if (u.endsWith(`/v1/invoices/${id}`)) return new Response(JSON.stringify({ id, status }), { status: 200 });
    return new Response('{"error":{"message":"unexpected"}}', { status: 500 });
  }) as unknown as typeof fetch;
/** CVL-400 row 10: with the order stored, Stripe is never asked. */
const neverAsked = (async () => { throw new Error('Stripe was asked'); }) as unknown as typeof fetch;

async function markers(): Promise<Array<{ event_id: string; applied: string }>> {
  return store.query('SELECT event_id, applied FROM stripe_events WHERE workspace_id = $1 ORDER BY received_at, event_id', [ws]);
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  store = db.rawDriver() as unknown as PgDriver;
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  ws = (await db.createWorkspace('live shop', 'https://live.example')).workspace_id;
});

describe('customer.subscription.created — the period end lands, the plan does not move here', () => {
  it('records the period end from the item and the cancel flag; writes no plan and no marker', async () => {
    const out = await deliver(subscriptionEvent({ id: 'evt_created', type: 'customer.subscription.created', periodEnd: PERIOD_END }));
    expect(out.status).toBe(200);
    const state = await getSubscriptionState(store, ws);
    expect(state.periodEnd).toBe(iso(PERIOD_END));
    expect(state.cancelAtPeriodEnd).toBe(false);
    expect((await getWorkspacePlan(store, ws)).stored).toBeNull();
    expect(await markers()).toEqual([]);
  });

  it('reads the older top-level current_period_end too', async () => {
    await deliver(subscriptionEvent({ id: 'evt_created_old', type: 'customer.subscription.created', topLevelPeriodEnd: PERIOD_END + 5 }));
    expect((await getSubscriptionState(store, ws)).periodEnd).toBe(iso(PERIOD_END + 5));
  });
});

describe('customer.subscription.updated — period and cancel flag every time, the tier when it changed', () => {
  it('a cancel at period end is recorded even though the tier is unchanged', async () => {
    await setWorkspacePlan(store, ws, 'pro', 'month');
    const out = await deliver(subscriptionEvent({ id: 'evt_cancel_flag', type: 'customer.subscription.updated', periodEnd: PERIOD_END, cancelAtPeriodEnd: true }));
    expect(out.body).toEqual({ ok: true, ignored: 'customer.subscription.updated', reason: 'nothing changed' });
    const state = await getSubscriptionState(store, ws);
    expect(state.cancelAtPeriodEnd).toBe(true);
    expect(state.periodEnd).toBe(iso(PERIOD_END));
  });

  it('a scheduled downgrade landing clears the pending change and its schedule', async () => {
    await setWorkspacePlan(store, ws, 'scale', 'month', 25_000);
    await setPendingChange(store, ws, { plan: 'pro', interval: 'month', visits: null }, 'sub_sched_1');
    const out = await deliver(subscriptionEvent({ id: 'evt_phase2', type: 'customer.subscription.updated', plan: 'pro', periodEnd: PERIOD_END + 30 * 86400 }));
    expect(out.body).toEqual({ ok: true, applied: 'plan', credits: 0 });
    expect((await getWorkspacePlan(store, ws)).stored).toBe('pro');
    const state = await getSubscriptionState(store, ws);
    expect(state.pending).toBeNull();
    expect(state.scheduleId).toBeNull();
    expect(state.periodEnd).toBe(iso(PERIOD_END + 30 * 86400));
  });

  it('a subscription that is not active records nothing', async () => {
    await deliver(subscriptionEvent({ id: 'evt_past_due', type: 'customer.subscription.updated', status: 'past_due', periodEnd: PERIOD_END }));
    expect((await getSubscriptionState(store, ws)).periodEnd).toBeNull();
  });
});

describe('invoice.paid — a renewal: the next period end, the failure cleared, once', () => {
  it('sets the period end from the line, clears payment_failed_at, records a renewal marker, moves no credits', async () => {
    await setWorkspacePlan(store, ws, 'pro', 'month');
    await deliver(invoiceEvent({ id: 'evt_failed_1', type: 'invoice.payment_failed' }));
    expect((await getSubscriptionState(store, ws)).paymentFailedAt).not.toBeNull();
    const out = await deliver(invoiceEvent({ id: 'evt_paid_1', type: 'invoice.paid', periodEnd: PERIOD_END }));
    expect(out.body).toEqual({ ok: true, applied: 'renewal' });
    const state = await getSubscriptionState(store, ws);
    expect(state.periodEnd).toBe(iso(PERIOD_END));
    expect(state.paymentFailedAt).toBeNull();
    expect((await markers()).map((m) => m.applied)).toEqual(['payment_failed', 'renewal']);
    const [ledger] = await store.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM credit_ledger WHERE billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [ws]);
    expect(Number(ledger!.n)).toBe(0);
  });

  it('a redelivery is a duplicate; the older invoice shape is read too; an invoice that is not ours is ignored', async () => {
    await deliver(invoiceEvent({ id: 'evt_paid_dup', type: 'invoice.paid', periodEnd: PERIOD_END }));
    expect((await deliver(invoiceEvent({ id: 'evt_paid_dup', type: 'invoice.paid', periodEnd: PERIOD_END }))).body).toEqual({ ok: true, duplicate: true });
    await deliver(invoiceEvent({ id: 'evt_paid_legacy', type: 'invoice.paid', periodEnd: PERIOD_END + 1, legacyShape: true }));
    expect((await getSubscriptionState(store, ws)).periodEnd).toBe(iso(PERIOD_END + 1));
    const out = await deliver(invoiceEvent({ id: 'evt_paid_theirs', type: 'invoice.paid', noWorkspace: true }));
    expect(out.body).toMatchObject({ ok: true, ignored: 'invoice.paid' });
  });
});

describe('invoice.paid against the wrong subscription, and a failure redelivered after a paid invoice', () => {
  it('a paid invoice of a subscription that is not the one on file is ignored (SEC-06)', async () => {
    await setWorkspacePlan(store, ws, 'pro', 'month');
    await store.exec(`UPDATE billing_accounts SET stripe_subscription_id = 'sub_live' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [ws]);
    await deliver(invoiceEvent({ id: 'evt_f_stale', type: 'invoice.payment_failed' }));
    const out = await deliver(invoiceEvent({ id: 'evt_paid_old', type: 'invoice.paid', periodEnd: PERIOD_END, subscription: 'sub_old' }));
    expect(out.body).toEqual({ ok: true, ignored: 'invoice.paid', reason: 'stale_subscription' });
    const state = await getSubscriptionState(store, ws);
    expect(state.periodEnd).toBeNull();
    expect(state.paymentFailedAt).not.toBeNull();
  });

  it('a redelivered failure after a paid invoice is a duplicate and does NOT re-arm the grace clock', async () => {
    const old = Math.floor(Date.now() / 1000) - 9 * 86400;
    await deliver(invoiceEvent({ id: 'evt_f_redelivered', type: 'invoice.payment_failed', created: old }));
    expect((await getSubscriptionState(store, ws)).paymentFailedAt).toBe(iso(old));
    await deliver(invoiceEvent({ id: 'evt_paid_after', type: 'invoice.paid', periodEnd: PERIOD_END }));
    expect((await getSubscriptionState(store, ws)).paymentFailedAt).toBeNull();
    const again = await deliver(invoiceEvent({ id: 'evt_f_redelivered', type: 'invoice.payment_failed', created: old }));
    expect(again.body).toEqual({ ok: true, duplicate: true });
    expect((await getSubscriptionState(store, ws)).paymentFailedAt).toBeNull();
  });
});

// CVL-400 row 10 (OCR CON-756): a failure is not a redelivery when it is a DIFFERENT event — an
// old subscription's invoice, or a failure Stripe sent out of order after a later invoice was paid.
// Either re-armed the grace clock on a paid-up account, and the sweep then cancelled it.
describe('a stale invoice.payment_failed never re-arms the grace clock (CVL-400)', () => {
  it('a failure of a subscription that is not the one on file is ignored, like a paid one (SEC-06)', async () => {
    await setWorkspacePlan(store, ws, 'pro', 'month');
    await store.exec(`UPDATE billing_accounts SET stripe_subscription_id = 'sub_live' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [ws]);
    const out = await deliver(invoiceEvent({ id: 'evt_f_old_sub', type: 'invoice.payment_failed', subscription: 'sub_old' }));
    expect(out.body).toEqual({ ok: true, ignored: 'invoice.payment_failed', reason: 'stale_subscription' });
    expect((await getSubscriptionState(store, ws)).paymentFailedAt).toBeNull();
  });

  it('the older invoice shape names its subscription at the top level, and is judged the same', async () => {
    await setWorkspacePlan(store, ws, 'pro', 'month');
    await store.exec(`UPDATE billing_accounts SET stripe_subscription_id = 'sub_live' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [ws]);
    const out = await deliver(invoiceEvent({ id: 'evt_f_old_legacy', type: 'invoice.payment_failed', subscription: 'sub_old', legacyShape: true }));
    expect(out.body).toEqual({ ok: true, ignored: 'invoice.payment_failed', reason: 'stale_subscription' });
    expect((await getSubscriptionState(store, ws)).paymentFailedAt).toBeNull();
  });

  // The order is Stripe's `created`, stored on invoice.paid (0446) and compared under the lock.
  const T = Math.floor(Date.now() / 1000) - 40 * 86400;

  it('a failure for an invoice created at or before the newest paid one is stale, and Stripe is not asked', async () => {
    await deliver(invoiceEvent({ id: 'evt_paid_first', type: 'invoice.paid', periodEnd: PERIOD_END, invoice: 'in_a', invoiceCreated: T }));
    const out = await deliver(invoiceEvent({ id: 'evt_f_late', type: 'invoice.payment_failed', invoice: 'in_a', invoiceCreated: T }), neverAsked);
    expect(out.body).toEqual({ ok: true, ignored: 'invoice.payment_failed', reason: 'stale_failure' });
    expect((await getSubscriptionState(store, ws)).paymentFailedAt).toBeNull();
    expect((await markers()).map((m) => m.event_id)).not.toContain('evt_f_late');
  });

  it('a later invoice of its own that fails after a paid one starts the clock (no ask)', async () => {
    await deliver(invoiceEvent({ id: 'evt_paid_then', type: 'invoice.paid', periodEnd: PERIOD_END, invoice: 'in_a', invoiceCreated: T }));
    const out = await deliver(invoiceEvent({ id: 'evt_f_real', type: 'invoice.payment_failed', invoice: 'in_b', invoiceCreated: T + 30 * 86400, created: T + 30 * 86400 }), neverAsked);
    expect(out.body).toEqual({ ok: true, applied: 'payment_failed' });
    expect((await getSubscriptionState(store, ws)).paymentFailedAt).toBe(iso(T + 30 * 86400));
  });

  it('a late paid event for an OLDER invoice does not clear a newer failure; the newer one paid does', async () => {
    await deliver(invoiceEvent({ id: 'evt_f_b', type: 'invoice.payment_failed', invoice: 'in_b', invoiceCreated: T + 30 * 86400, created: T + 30 * 86400 }), invoiceNow('open', 'in_b'));
    await deliver(invoiceEvent({ id: 'evt_paid_a_late', type: 'invoice.paid', periodEnd: PERIOD_END, invoice: 'in_a', invoiceCreated: T }));
    expect((await getSubscriptionState(store, ws)).paymentFailedAt).toBe(iso(T + 30 * 86400));
    await deliver(invoiceEvent({ id: 'evt_paid_b', type: 'invoice.paid', periodEnd: PERIOD_END, invoice: 'in_b', invoiceCreated: T + 30 * 86400 }));
    expect((await getSubscriptionState(store, ws)).paymentFailedAt).toBeNull();
  });

  it('nothing stored yet (paid before 0446): Stripe is asked once, outside the transaction — paid means stale', async () => {
    const out = await deliver(invoiceEvent({ id: 'evt_f_legacy', type: 'invoice.payment_failed', invoice: 'in_old' }), invoiceNow('paid', 'in_old'));
    expect(out.body).toEqual({ ok: true, ignored: 'invoice.payment_failed', reason: 'stale_failure' });
    expect((await getSubscriptionState(store, ws)).paymentFailedAt).toBeNull();
  });

  // Re-review: a legacy account (paid before 0446) whose NEWER invoice was paid, with this one still
  // open, is stale — and the paid one is backfilled on first touch.
  it('nothing stored: the newest paid invoice is listed, backfilled, and an older open failure is stale', async () => {
    const out = await deliver(invoiceEvent({ id: 'evt_f_legacy_old', type: 'invoice.payment_failed', invoice: 'in_x', invoiceCreated: T }), invoiceNow('open', 'in_x', { id: 'in_y', created: T + 30 * 86400 }));
    expect(out.body).toEqual({ ok: true, ignored: 'invoice.payment_failed', reason: 'stale_failure' });
    const [b] = await store.query<{ id: string | null }>('SELECT last_paid_invoice_id AS id FROM billing_accounts WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [ws]);
    expect(b!.id).toBe('in_y');
  });

  it('a tie on created: the same invoice is stale, another invoice arms', async () => {
    await deliver(invoiceEvent({ id: 'evt_paid_tie', type: 'invoice.paid', periodEnd: PERIOD_END, invoice: 'in_a', invoiceCreated: T }));
    expect((await deliver(invoiceEvent({ id: 'evt_f_same', type: 'invoice.payment_failed', invoice: 'in_a', invoiceCreated: T }), neverAsked)).body).toMatchObject({ reason: 'stale_failure' });
    expect((await deliver(invoiceEvent({ id: 'evt_f_other', type: 'invoice.payment_failed', invoice: 'in_b', invoiceCreated: T, created: T }), neverAsked)).body).toEqual({ ok: true, applied: 'payment_failed' });
  });

  it('nothing stored and Stripe unreachable: 500 for a redelivery, the clock is never armed on an unknown', async () => {
    const down = (async () => new Response('{"error":{"message":"down"}}', { status: 503 })) as unknown as typeof fetch;
    const out = await deliver(invoiceEvent({ id: 'evt_f_down', type: 'invoice.payment_failed' }), down);
    expect(out.status).toBe(500);
    expect((await getSubscriptionState(store, ws)).paymentFailedAt).toBeNull();
    expect((await markers()).map((m) => m.event_id)).not.toContain('evt_f_down');
  });
});

describe('invoice.payment_failed — the grace clock starts at the FIRST failure', () => {
  it('stamps payment_failed_at with the event time and keeps the earliest on a second failure', async () => {
    const first = 1_790_000_000;
    await deliver(invoiceEvent({ id: 'evt_f1', type: 'invoice.payment_failed', created: first }));
    await deliver(invoiceEvent({ id: 'evt_f2', type: 'invoice.payment_failed', created: first + 3 * 86400 }));
    expect((await getSubscriptionState(store, ws)).paymentFailedAt).toBe(iso(first));
    expect((await markers()).map((m) => m.applied)).toEqual(['payment_failed', 'payment_failed']);
  });
});

describe('customer.subscription.deleted — a clean slate', () => {
  it('clears the period, the cancel flag, the pending change, the schedule and the failure', async () => {
    await setWorkspacePlan(store, ws, 'pro', 'month');
    await deliver(subscriptionEvent({ id: 'evt_u', type: 'customer.subscription.updated', periodEnd: PERIOD_END, cancelAtPeriodEnd: true }));
    await setPendingChange(store, ws, { plan: 'free', interval: null, visits: null }, null);
    await deliver(invoiceEvent({ id: 'evt_f', type: 'invoice.payment_failed' }));
    const raw = JSON.stringify({
      id: 'evt_deleted', object: 'event', type: 'customer.subscription.deleted', created: Math.floor(Date.now() / 1000) + 10,
      data: { object: { id: 'sub_live', object: 'subscription', status: 'canceled', metadata: { workspace_id: ws } } },
    });
    expect((await deliver(raw)).body).toEqual({ ok: true, applied: 'cancel' });
    expect((await getWorkspacePlan(store, ws)).stored).toBe('free');
    expect(await getSubscriptionState(store, ws)).toEqual({ periodEnd: null, cancelAtPeriodEnd: false, pending: null, scheduleId: null, paymentFailedAt: null, subscriptionId: null });
  });
});
