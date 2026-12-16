import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { PLANS, billingPeriod } from '../../../packages/db/src/plans.ts';
import { stripeEnv } from '../lib/stripe-env.ts';
import { handleStripeWebhook, signStripePayload } from '../lib/stripe-webhook.ts';
import { refillMonthlyCredits } from '../lib/billing-refill.ts';

/**
 * THE REST OF A SUBSCRIPTION'S LIFE — after the first payment.
 *
 * Until now the webhook handled one event: the completed Checkout, which set
 * the plan and granted the first month. Nothing granted the second month, and
 * nothing noticed a cancellation. Selling a year makes both gaps loud: twelve
 * months paid, one month of credits granted, and a subscription Stripe has
 * ended still on file as paid. Three things close them, each proven here:
 *
 *   1. The completed session's `customer` is written to the workspace, so the
 *      room can open Stripe's billing page (invoices, card, cancel).
 *   2. `customer.subscription.deleted` returns the workspace to Free, once —
 *      a marker row per event, the same rule 0135 set for purchases.
 *   3. `refillMonthlyCredits` grants the current period to every workspace
 *      with a plan on file, idempotently — the cron the ledger's unique index
 *      was written for. A yearly buyer gets twelve grants from twelve runs.
 *
 * The signature check is not re-proven here; `stripe-webhook.test.ts` owns it.
 */

const TEST_WHSEC = 'whsec_localonly_0000000000000000';
const STRIPE = stripeEnv({
  CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000',
  CVL_STRIPE_WEBHOOK_SECRET: TEST_WHSEC,
});

let db: ConvertlyftDb;
let store: PgDriver;
let ws: string;

async function balance(): Promise<number> {
  const rows = await store.query<{ total: string }>(
    'SELECT coalesce(sum(amount), 0)::text AS total FROM credit_ledger WHERE billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1)',
    [ws],
  );
  return Number(rows[0]?.total ?? 0);
}
async function grants(workspace = ws): Promise<string[]> {
  const rows = await store.query<{ period: string }>(
    `SELECT period FROM credit_ledger WHERE billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1) AND entry_type = 'grant' ORDER BY period`,
    [workspace],
  );
  return rows.map((r) => r.period);
}
async function workspaceRow(): Promise<{ plan: string | null; stripe_customer_id: string | null }> {
  const rows = await store.query<{ plan: string | null; stripe_customer_id: string | null }>(
    'SELECT plan, stripe_customer_id FROM billing_accounts WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)',
    [ws],
  );
  return rows[0]!;
}
async function markers(): Promise<Array<{ event_id: string; applied: string; credits: string }>> {
  return store.query(
    `SELECT event_id, applied, credits::text AS credits FROM stripe_events WHERE workspace_id = $1 ORDER BY received_at, event_id`,
    [ws],
  );
}

function completed(opts: {
  id: string;
  plan: string;
  interval?: 'month' | 'year';
  amountTotal: number;
  customer?: string | null;
  subscription?: string;
  created?: number;
}): string {
  const metadata: Record<string, string> = { workspace_id: ws, cvl_kind: 'plan', cvl_plan: opts.plan };
  if (opts.interval) metadata.cvl_interval = opts.interval;
  return JSON.stringify({
    id: opts.id,
    object: 'event',
    type: 'checkout.session.completed',
    ...(opts.created ? { created: opts.created } : {}),
    data: {
      object: {
        id: 'cs_test_fixture',
        object: 'checkout.session',
        mode: 'subscription',
        ...(opts.subscription ? { subscription: opts.subscription } : {}),
        amount_total: opts.amountTotal,
        currency: 'usd',
        payment_status: 'paid',
        customer: opts.customer === undefined ? 'cus_test_fixture' : opts.customer,
        client_reference_id: ws,
        metadata,
      },
    },
  });
}

function subscriptionDeleted(opts: { id: string; workspaceId?: string | null; sub?: string; created?: number }): string {
  const metadata: Record<string, string> = {};
  if (opts.workspaceId !== null) metadata.workspace_id = opts.workspaceId ?? ws;
  return JSON.stringify({
    id: opts.id,
    object: 'event',
    type: 'customer.subscription.deleted',
    ...(opts.created ? { created: opts.created } : {}),
    data: { object: { id: opts.sub ?? 'sub_test_fixture', object: 'subscription', status: 'canceled', metadata } },
  });
}

/** CVL-400 row 28: Stripe stamps every event with its mode, and the handler drops an unstamped one. Fixtures are sandbox events. */
function sandbox(raw: string): string {
  try { const e = JSON.parse(raw) as object; return 'livemode' in e ? raw : JSON.stringify({ livemode: false, ...e }); } catch { return raw; }
}

function deliver(raw: string) {
  raw = sandbox(raw);
  const at = Date.now();
  return handleStripeWebhook({ store, stripe: STRIPE, raw, signature: signStripePayload(raw, TEST_WHSEC, at), now: new Date(at) });
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  store = db.rawDriver() as unknown as PgDriver;
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  ws = (await db.createWorkspace('yearly shop', 'https://shop.example')).workspace_id;
});

describe('a yearly purchase', () => {
  it('is priced at the yearly figure, records the plan and grants ONE month of credits', async () => {
    const outcome = await deliver(
      completed({ id: 'evt_year', plan: 'pro', interval: 'year', amountTotal: PLANS.pro.priceUsdYearly * 100 }),
    );
    expect(outcome.body).toEqual({ ok: true, applied: 'plan', credits: PLANS.pro.creditsPerMonth });
    expect((await workspaceRow()).plan).toBe('pro');
    expect(await balance()).toBe(PLANS.pro.creditsPerMonth);
  });
  it('is refused when a yearly session carries the monthly amount', async () => {
    const outcome = await deliver(
      completed({ id: 'evt_year_short', plan: 'pro', interval: 'year', amountTotal: PLANS.pro.priceUsdMonthly * 100 }),
    );
    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ ok: true, ignored: 'checkout.session.completed' });
    expect((await workspaceRow()).plan).toBeNull();
    expect(await balance()).toBe(0);
  });
});

describe('the customer id is written by the completed session', () => {
  it('lands on the workspace, so the room can open Stripe’s billing page', async () => {
    expect((await workspaceRow()).stripe_customer_id).toBeNull();
    await deliver(completed({ id: 'evt_cust', plan: 'pro', amountTotal: PLANS.pro.priceUsdMonthly * 100, customer: 'cus_abc' }));
    expect((await workspaceRow()).stripe_customer_id).toBe('cus_abc');
  });
  it('is left alone when the session carries none', async () => {
    await store.exec('UPDATE billing_accounts SET stripe_customer_id = $1 WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $2)', ['cus_kept', ws]);
    await deliver(completed({ id: 'evt_nocust', plan: 'pro', amountTotal: PLANS.pro.priceUsdMonthly * 100, customer: null }));
    expect((await workspaceRow()).stripe_customer_id).toBe('cus_kept');
  });
});

describe('a cancelled subscription returns the workspace to Free, once', () => {
  it('sets plan = free, records a cancel marker, posts nothing to the ledger', async () => {
    await deliver(completed({ id: 'evt_buy', plan: 'pro', amountTotal: PLANS.pro.priceUsdMonthly * 100 }));
    const before = await balance();
    const outcome = await deliver(subscriptionDeleted({ id: 'evt_gone' }));
    expect(outcome.status).toBe(200);
    expect(outcome.body).toEqual({ ok: true, applied: 'cancel' });
    expect((await workspaceRow()).plan).toBe('free');
    expect(await balance()).toBe(before);
    expect((await markers()).map((m) => [m.event_id, m.applied, m.credits])).toEqual([
      ['evt_buy', 'plan', String(PLANS.pro.creditsPerMonth)],
      ['evt_gone', 'cancel', '0'],
    ]);
  });
  it('a redelivery is a duplicate and changes nothing', async () => {
    await deliver(completed({ id: 'evt_buy2', plan: 'pro', amountTotal: PLANS.pro.priceUsdMonthly * 100 }));
    const raw = subscriptionDeleted({ id: 'evt_gone2' });
    await deliver(raw);
    expect((await deliver(raw)).body).toEqual({ ok: true, duplicate: true });
    expect((await markers()).filter((m) => m.event_id === 'evt_gone2')).toHaveLength(1);
  });
  it('a deletion naming no workspace is acknowledged and ignored', async () => {
    const outcome = await deliver(subscriptionDeleted({ id: 'evt_orphan', workspaceId: null }));
    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ ok: true, ignored: 'customer.subscription.deleted' });
    expect((await workspaceRow()).plan).toBeNull();
  });
});

describe('SEC-06 — a late or stale cancellation cannot end a newer subscription', () => {
  const growth = PLANS.pro.priceUsdMonthly * 100;
  const nowSec = () => Math.floor(Date.now() / 1000);

  it('a deletion for an OLD subscription id leaves the current plan alone', async () => {
    await deliver(completed({ id: 'evt_new_sub', plan: 'pro', amountTotal: growth, subscription: 'sub_new' }));
    const outcome = await deliver(subscriptionDeleted({ id: 'evt_old_gone', sub: 'sub_old', created: nowSec() }));
    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ ok: true, ignored: 'customer.subscription.deleted', reason: 'stale_subscription' });
    expect((await workspaceRow()).plan).toBe('pro');
  });

  it('a deletion created BEFORE the last billing change is stale, even for the same id', async () => {
    await deliver(completed({ id: 'evt_buy_t', plan: 'pro', amountTotal: growth, subscription: 'sub_same', created: nowSec() }));
    const outcome = await deliver(subscriptionDeleted({ id: 'evt_gone_early', sub: 'sub_same', created: nowSec() - 3600 }));
    expect(outcome.body).toMatchObject({ ignored: 'customer.subscription.deleted', reason: 'stale_subscription' });
    expect((await workspaceRow()).plan).toBe('pro');
  });

  it('the deletion of the CURRENT subscription still returns the workspace to Free', async () => {
    await deliver(completed({ id: 'evt_buy_c', plan: 'pro', amountTotal: growth, subscription: 'sub_cur', created: nowSec() - 60 }));
    const outcome = await deliver(subscriptionDeleted({ id: 'evt_cur_gone', sub: 'sub_cur', created: nowSec() }));
    expect(outcome.body).toEqual({ ok: true, applied: 'cancel' });
    expect((await workspaceRow()).plan).toBe('free');
  });
});

describe('the monthly refill — the cron the ledger’s unique index was written for', () => {
  it('grants the period once to every workspace with a plan on file, and skips the rest', async () => {
    const other = (await db.createWorkspace('other shop', 'https://other.example')).workspace_id;
    const bare = (await db.createWorkspace('bare shop', 'https://bare.example')).workspace_id;
    await store.exec(`UPDATE billing_accounts SET plan = 'pro' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [ws]);
    await store.exec(`UPDATE billing_accounts SET plan = 'free' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [other]);
    // The in-memory database is shared by every test in this file, so the
    // counts are asserted per workspace; only "nothing left to grant" is global.
    const now = new Date('2026-10-03T09:00:00Z');
    const first = await refillMonthlyCredits(store, now);
    expect(first.granted).toBeGreaterThanOrEqual(2);
    expect(first.failed).toBe(0);
    const period = billingPeriod(now, 'UTC');
    expect(await grants(ws)).toEqual([period]);
    expect(await grants(other)).toEqual([period]);
    expect(await grants(bare)).toEqual([]);
    expect(await balance()).toBe(PLANS.pro.creditsPerMonth);
    const second = await refillMonthlyCredits(store, now);
    expect(second.granted).toBe(0);
    expect(second.skipped).toBe(first.granted + first.skipped);
    expect(await balance()).toBe(PLANS.pro.creditsPerMonth);
  });
  it('a yearly buyer gets a new grant when the period turns, not before', async () => {
    await deliver(completed({ id: 'evt_year_refill', plan: 'pro', interval: 'year', amountTotal: PLANS.pro.priceUsdYearly * 100 }));
    const now = new Date();
    await refillMonthlyCredits(store, now);
    expect(await grants(ws)).toHaveLength(1); // this month was granted at purchase; the refill added nothing
    expect(await balance()).toBe(PLANS.pro.creditsPerMonth);
    const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 15, 12));
    await refillMonthlyCredits(store, nextMonth);
    expect(await grants(ws)).toHaveLength(2);
    // 0248: last month's unspent credits expire, so the refill lands on the pool.
    expect(await balance()).toBe(PLANS.pro.creditsPerMonth);
  });
});

describe('invoice.payment_failed (0252)', () => {
  const failed = (id: string, metadata: Record<string, string>, shape: 'parent' | 'legacy' = 'parent') =>
    JSON.stringify({
      id,
      object: 'event',
      type: 'invoice.payment_failed',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: shape === 'parent'
          ? { object: 'invoice', parent: { subscription_details: { metadata } } }
          : { object: 'invoice', subscription_details: { metadata } },
      },
    });

  it('records the failure once, so the sweep can tell the owner, and moves nothing', async () => {
    const before = await balance();
    expect((await deliver(failed('evt_fail_1', { workspace_id: ws }))).body).toEqual({ ok: true, applied: 'payment_failed' });
    expect((await deliver(failed('evt_fail_1', { workspace_id: ws }))).body).toEqual({ ok: true, duplicate: true });
    expect((await markers()).filter((m) => m.applied === 'payment_failed')).toEqual([
      { event_id: 'evt_fail_1', applied: 'payment_failed', credits: '0' },
    ]);
    expect(await balance()).toBe(before);
  });

  it('reads the older invoice shape too', async () => {
    expect((await deliver(failed('evt_fail_2', { workspace_id: ws }, 'legacy'))).body).toEqual({ ok: true, applied: 'payment_failed' });
  });

  it('acknowledges an invoice that is not ours without recording it', async () => {
    const out = await deliver(failed('evt_fail_3', {}));
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ ok: true, ignored: 'invoice.payment_failed', reason: 'no workspace on the invoice' });
  });
});
