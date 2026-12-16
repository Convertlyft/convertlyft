import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { PLANS } from '../../../packages/db/src/plans.ts';
import { stripeEnv } from '../lib/stripe-env.ts';
import { handleStripeWebhook, signStripePayload } from '../lib/stripe-webhook.ts';
import { scheduleDowngrade } from '../lib/stripe-subscription.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * Admin A4 — the customer side of price books (decisions §6.1, R7 A+D, R8 A).
 *
 *   checkout   the room sends the version it displayed; a stale one is 409
 *              price_changed; the session is priced from the pinned version and
 *              names it (and the promo) on session + subscription metadata.
 *   webhook    re-derives the amount from the version the session names; an
 *              unknown or unpublished version is refused; a completed plan
 *              purchase pins the account; a schedule phase starting
 *              (customer.subscription.updated carrying the phase's metadata)
 *              moves the pin and closes the move.
 *   schedule   phase 1 keeps today's price to the renewal, phase 2 is the new
 *              version's price_data with proration none.
 * Stripe is mocked throughout; nothing here reaches a live or test API.
 */

const WHSEC = 'whsec_localonly_0000000000000000';
const STRIPE = stripeEnv({ CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: WHSEC })!;

let db: ConvertlyftDb;
let driver: PgDriver;
let server: Server;
let base: string;
let owner: Principal;
let ws: string;
let acct: string;
let calls: Array<{ url: string; params: URLSearchParams; headers: Record<string, string> }> = [];

const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url);
  calls.push({ url: u, params: new URLSearchParams(String(init?.body ?? '')), headers: (init?.headers ?? {}) as Record<string, string> });
  if (/\/checkout\/sessions$/.test(u)) return new Response(JSON.stringify({ id: 'cs_a4', url: 'https://checkout.stripe.com/a4' }), { status: 200 });
  if (/\/v1\/subscription_schedules$/.test(u)) {
    return new Response(JSON.stringify({ id: 'sub_sched_a4', phases: [{ start_date: 1_760_000_000, end_date: 1_790_000_000, items: [{ price: 'price_v1' }] }] }), { status: 200 });
  }
  if (/\/v1\/subscription_schedules\/sub_sched_a4$/.test(u)) return new Response(JSON.stringify({ id: 'sub_sched_a4' }), { status: 200 });
  if (/\/v1\/products$/.test(u)) return new Response(JSON.stringify({ id: 'prod_a4' }), { status: 200 });
  return new Response('{"error":{"message":"unexpected"}}', { status: 500 });
}) as unknown as typeof fetch;

const pin = async () => Number((await driver.query<{ v: number }>('SELECT price_book_version AS v FROM billing_accounts WHERE id = $1', [acct]))[0]!.v);

/** A published v2: v1's rows with Pro at $45 a month. */
async function publishV2() {
  if ((await driver.query('SELECT 1 FROM price_book_versions WHERE version = 2')).length > 0) return;
  await driver.exec(`INSERT INTO price_book_versions (version, label, status, based_on, credit_multiplier, pack_credits, pack_usd, field_modes, source)
    SELECT 2, 'v2', 'draft', 1, credit_multiplier, pack_credits, pack_usd, field_modes, 'admin' FROM price_book_versions WHERE version = 1`);
  await driver.exec(`INSERT INTO price_book_plans SELECT 2, plan, step_visits, legacy, CASE WHEN plan = 'pro' THEN 45 ELSE price_usd_monthly END,
    price_usd_yearly, credits_per_month, visits_per_month, pages_per_month, event_retention_months FROM price_book_plans WHERE version = 1`);
  await driver.exec(`UPDATE price_book_versions SET status = 'published', published_at = now(), effective_at = now(), grandfather = true WHERE version = 2`);
}

async function deliver(type: string, object: Record<string, unknown>, id = `evt_${Math.random().toString(36).slice(2)}`) {
  const raw = JSON.stringify({ id, type, livemode: false, created: Math.floor(Date.now() / 1000), data: { object } });
  const now = new Date();
  return handleStripeWebhook({ store: driver, stripe: STRIPE, raw, signature: signStripePayload(raw, WHSEC, now.getTime()), now });
}

const proSession = (amount: number, meta: Record<string, string>) => ({
  id: `cs_${Math.random().toString(36).slice(2)}`, object: 'checkout.session', mode: 'subscription', payment_status: 'paid',
  currency: 'usd', amount_total: amount, subscription: 'sub_a4', customer: 'cus_a4',
  metadata: { workspace_id: ws, cvl_kind: 'plan', cvl_plan: 'pro', cvl_interval: 'month', ...meta },
});

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('a4', 'https://a4.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner-a4@example.com');
  await grant(db, ws, owner, 'owner');
  acct = (await driver.query<{ id: string }>('SELECT billing_account_id::text AS id FROM workspaces WHERE id = $1', [ws]))[0]!.id;
  server = createConnectServer({
    env: { ...AUTHZ_ENV, CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: WHSEC },
    store: driver, fetchImpl, paidPlansOpen: true,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});
beforeEach(() => {
  calls = [];
});

const checkout = (body: Record<string, unknown>) =>
  fetch(`${base}/connect/billing/checkout`, { method: 'POST', headers: as(owner), body: JSON.stringify({ ws, ...body }) });

describe('checkout (R7 A+D)', () => {
  it('a stale or missing displayed version is 409 price_changed with the version in force; Stripe is not asked', async () => {
    expect(await pin()).toBe(1);
    for (const shown of [undefined, 2, '1']) {
      const res = await checkout({ kind: 'plan', plan: 'pro', interval: 'month', ...(shown === undefined ? {} : { price_version: shown }) });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'price_changed', price_version: 1 });
    }
    expect(calls).toHaveLength(0);
  });

  it('the pinned version prices the session and rides on session and subscription metadata', async () => {
    const res = await checkout({ kind: 'plan', plan: 'pro', interval: 'month', price_version: 1 });
    expect(res.status).toBe(200);
    const p = calls.find((c) => /\/checkout\/sessions$/.test(c.url))!.params;
    expect(p.get('line_items[0][price_data][unit_amount]')).toBe(String(PLANS.pro.priceUsdMonthly * 100));
    expect(p.get('metadata[cvl_price_version]')).toBe('1');
    expect(p.get('subscription_data[metadata][cvl_price_version]')).toBe('1');
    // guard: CVL-448 (a) — no packs are sold, switch or not (billing-routes refuses a top-up before pricing it), so
    // the pinned version no longer rides on a pack's payment intent: the pack is refused and Stripe is not asked.
    const before = calls.length;
    const packs = await checkout({ kind: 'topup', packs: 2, price_version: 1 });
    expect(packs.status).toBe(409);
    expect(await packs.json()).toEqual({ error: 'packs_not_sold' });
    expect(calls).toHaveLength(before);
  });
});

describe('the webhook re-derives the amount from the version the session names (R7 A)', () => {
  it('refuses an unknown or unpublished version, whatever the amount', async () => {
    for (const v of ['99', 'abc']) {
      const out = await deliver('checkout.session.completed', proSession(PLANS.pro.priceUsdMonthly * 100, { cvl_price_version: v }));
      expect(out.body).toMatchObject({ ok: true, ignored: 'checkout.session.completed', reason: 'the event names a price version we do not publish' });
    }
    await driver.exec(`INSERT INTO price_book_versions (version, label, status, credit_multiplier, pack_credits, pack_usd, field_modes, source)
      VALUES (50, 'draft', 'draft', 3000, 5000, 10, '{}'::jsonb, 'admin')`);
    const draft = await deliver('checkout.session.completed', proSession(PLANS.pro.priceUsdMonthly * 100, { cvl_price_version: '50' }));
    expect(draft.body).toMatchObject({ ignored: 'checkout.session.completed' });
    await driver.exec('DELETE FROM price_book_versions WHERE version = 50');
    expect((await driver.query<{ plan: string | null }>('SELECT plan FROM billing_accounts WHERE id = $1', [acct]))[0]!.plan).not.toBe('pro');
  });

  it('a session priced at v2 is held to v2: v1\'s figure is refused, v2\'s is applied and pins the account to v2', async () => {
    await publishV2();
    const wrong = await deliver('checkout.session.completed', proSession(PLANS.pro.priceUsdMonthly * 100, { cvl_price_version: '2' }));
    expect(wrong.body).toMatchObject({ ignored: 'checkout.session.completed' });
    const right = await deliver('checkout.session.completed', proSession(4500, { cvl_price_version: '2' }));
    expect(right.body).toMatchObject({ ok: true, applied: 'plan' });
    expect(await pin()).toBe(2);
    expect((await driver.query<{ plan: string }>('SELECT plan FROM billing_accounts WHERE id = $1', [acct]))[0]!.plan).toBe('pro');
  });
});

describe('a schedule phase starting moves the pin (R8 A)', () => {
  it('customer.subscription.updated carrying the phase metadata re-prices against that version, pins it and closes the move', async () => {
    await publishV2();
    await driver.exec('UPDATE billing_accounts SET price_book_version = 1, plan = $2, plan_interval = $3 WHERE id = $1', [acct, 'pro', 'month']);
    await driver.exec(`INSERT INTO price_book_moves (billing_account_id, kind, from_version, to_version, from_plan, to_plan, to_interval, effective_at, stripe_subscription_id, stripe_schedule_id)
      VALUES ($1, 'publish', 1, 2, 'pro', 'pro', 'month', now(), 'sub_a4', 'sub_sched_a4')`, [acct]);
    const sub = (amount: number) => ({
      id: 'sub_a4', status: 'active',
      items: { data: [{ id: 'si_a4', price: { unit_amount: amount, recurring: { interval: 'month' } } }] },
      metadata: { workspace_id: ws, cvl_kind: 'plan', cvl_plan: 'pro', cvl_interval: 'month', cvl_price_version: '2' },
    });
    // The item still at v1's figure is not v2's price: refused, nothing moves.
    expect((await deliver('customer.subscription.updated', sub(PLANS.pro.priceUsdMonthly * 100))).body).toMatchObject({ ignored: 'customer.subscription.updated' });
    expect(await pin()).toBe(1);
    const out = await deliver('customer.subscription.updated', sub(4500));
    expect(out.body).toMatchObject({ ok: true, applied: 'plan' });
    expect(await pin()).toBe(2);
    const [m] = await driver.query<{ status: string }>(`SELECT status FROM price_book_moves WHERE stripe_schedule_id = 'sub_sched_a4'`);
    expect(m!.status).toBe('applied');
  });
});

describe('a price book move rides on 0270\'s schedule path (R8 A)', () => {
  it('phase 0 keeps today\'s price to the first renewal after the notice; phase 1 is the new version\'s price, named on its metadata, idempotent on the move', async () => {
    await publishV2();
    const book = (await (await import('../../../packages/db/src/price-book.ts')).loadPublishedVersion(driver, 2))!;
    const at = new Date(1_792_000_000 * 1000);
    const out = await scheduleDowngrade(STRIPE, { referralCode: null,
      subscriptionId: 'sub_a4',
      current: { plan: 'pro', interval: 'month', visits: null },
      to: { plan: 'pro', interval: 'month', visits: null },
      workspaceId: ws, actorUserId: null, book, at, key: 'move-1',
    }, fetchImpl);
    expect(out).toEqual({ ok: true, scheduleId: 'sub_sched_a4' });
    const create = calls.find((c) => /\/v1\/subscription_schedules$/.test(c.url))!;
    expect(create.params.get('from_subscription')).toBe('sub_a4');
    expect(create.headers['Idempotency-Key']).toBe('move-1-schedule');
    const set = calls.find((c) => /\/v1\/subscription_schedules\/sub_sched_a4$/.test(c.url))!;
    expect(set.headers['Idempotency-Key']).toBe('move-1-phases');
    expect(set.params.get('phases[0][items][0][price]')).toBe('price_v1');
    expect(set.params.get('phases[0][end_date]')).toBe('1792000000');
    expect(set.params.get('phases[1][items][0][price_data][unit_amount]')).toBe('4500');
    // Stripe rejects `phases[iterations]` on this API version; phase 1 runs one period by duration.
    expect(set.params.get('phases[1][duration][interval]')).toBe('month');
    expect(set.params.get('phases[1][duration][interval_count]')).toBe('1');
    expect(set.params.get('phases[1][iterations]')).toBeNull();
    expect(set.params.get('phases[1][proration_behavior]')).toBe('none');
    expect(set.params.get('phases[1][metadata][cvl_plan]')).toBe('pro');
    expect(set.params.get('phases[1][metadata][cvl_price_version]')).toBe('2');
  });

  it('a downgrade on the same path names no version and ends phase 0 at the period end (0270 unchanged)', async () => {
    calls = [];
    await scheduleDowngrade(STRIPE, { referralCode: null,
      subscriptionId: 'sub_a4', current: { plan: 'scale', interval: 'month', visits: 25_000 },
      to: { plan: 'pro', interval: 'month', visits: null }, workspaceId: ws, actorUserId: null,
    }, fetchImpl);
    const set = calls.find((c) => /\/v1\/subscription_schedules\/sub_sched_a4$/.test(c.url))!;
    expect(set.params.get('phases[0][end_date]')).toBe('1790000000');
    expect(set.params.get('phases[1][items][0][price_data][unit_amount]')).toBe(String(PLANS.pro.priceUsdMonthly * 100));
    expect(set.params.has('phases[1][metadata][cvl_price_version]')).toBe(false);
    expect(set.headers['Idempotency-Key']).toBeUndefined();
  });
});

describe('the Billing read names the pinned version and, once open, shows its figures (R7 A)', () => {
  it('pinned to v2, Pro reads $45 a month and price_version is 2', async () => {
    await publishV2();
    await driver.exec('UPDATE billing_accounts SET price_book_version = 2 WHERE id = $1', [acct]);
    const body = (await (await fetch(`${base}/connect/billing?ws=${ws}`, { headers: as(owner) })).json()) as {
      price_version: number; tiers: Array<{ key: string; price: { amount: number } }>;
    };
    expect(body.price_version).toBe(2);
    expect(body.tiers.find((t) => t.key === 'pro')!.price.amount).toBe(45);
    await driver.exec('UPDATE billing_accounts SET price_book_version = 1 WHERE id = $1', [acct]);
  });
});

describe('auto top-up was removed (CVL-388 S30)', () => {
  it('the ceiling route no longer exists: nothing records a standing authority to spend', async () => {
    const res = await fetch(`${base}/connect/billing/auto-topup`, { method: 'POST', headers: as(owner), body: JSON.stringify({ ws, monthly_cap_usd: 20 }) });
    expect(res.status).toBe(404);
  });
});

describe('"keep my plan" does not release a price book move (A4 on 0270)', () => {
  it('a schedule carrying only a price move answers nothing_pending and Stripe is not asked', async () => {
    await publishV2();
    await driver.exec(`UPDATE billing_accounts SET stripe_schedule_id = 'sub_sched_move', stripe_customer_id = 'cus_a4' WHERE id = $1`, [acct]);
    await driver.exec(`INSERT INTO price_book_moves (billing_account_id, kind, from_version, to_version, effective_at, stripe_subscription_id, stripe_schedule_id)
      VALUES ($1, 'publish', 1, 2, now() + interval '30 days', 'sub_keep', 'sub_sched_move')`, [acct]);
    calls = [];
    const res = await fetch(`${base}/connect/billing/keep`, { method: 'POST', headers: as(owner), body: JSON.stringify({ ws }) });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'nothing_pending' });
    expect(calls).toHaveLength(0);
    await driver.exec(`DELETE FROM price_book_moves WHERE stripe_schedule_id = 'sub_sched_move'`);
    await driver.exec(`UPDATE billing_accounts SET stripe_schedule_id = NULL WHERE id = $1`, [acct]);
  });
});
