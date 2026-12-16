import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { PLANS } from '../../../packages/db/src/plans.ts';
import { stripeEnv } from '../lib/stripe-env.ts';
import { handleStripeWebhook, signStripePayload } from '../lib/stripe-webhook.ts';
import { getActiveSubscription } from '../lib/stripe-client.ts';
import { changeSubscriptionPlan, getLatestSubscription, scheduleDowngrade } from '../lib/stripe-subscription.ts';
import { getSubscriptionState, setPendingChange } from '../../../packages/db/src/workspace-plan.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * CHANGING THE PLAN ON FILE — an upgrade, or a switch between monthly and
 * yearly — WITHOUT opening a second subscription.
 *
 * Measured 2026-09-02: a second "Choose" with a plan on file opened a second
 * Checkout, and Stripe's portal has `subscription_update` disabled (our prices
 * are inline `price_data`, not catalogue Prices, so the portal has nothing to
 * offer). The pricing page nonetheless said "upgrades apply immediately and are
 * prorated" and "switch between monthly and annual any time from Billing".
 *
 * What makes it true, proven here:
 *   1. `changeSubscriptionPlan` asks Stripe to update the ONE subscription's
 *      item to the new tier/interval, prorated and invoiced now
 *      (`always_invoice`), and only if that invoice is paid
 *      (`error_if_incomplete`). The tier is still NOT written by the route.
 *   2. `customer.subscription.updated` — Stripe's signed word that the change
 *      happened — is what writes the tier and interval, re-pricing the item
 *      against `plans.ts` first, exactly as the completed session is.
 *   3. `POST /connect/billing/change` is owner-only, refuses without a customer
 *      or an active subscription, refuses the same plan and any downgrade, and
 *      `POST /connect/billing/checkout` refuses a tier while one is on file.
 *
 * No credits move on a change: 0135's header already decided that a tier
 * bought inside a funded month grants nothing; the next refill grants the new
 * tier's amount. The pricing page now says that in so many words.
 */

const TEST_WHSEC = 'whsec_localonly_0000000000000000';
const STRIPE = stripeEnv({
  CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000',
  CVL_STRIPE_WEBHOOK_SECRET: TEST_WHSEC,
})!;
const WS = 'cd8ca513-6c40-4041-808c-9f5d3d1a398b';

function capture(answers: Array<{ match: RegExp; status?: number; body: unknown }>) {
  const calls: Array<{ url: string; method: string; params: URLSearchParams }> = [];
  const fetchImpl = (async (target: string | URL | Request, init?: RequestInit) => {
    const url = String(target);
    calls.push({ url, method: init?.method ?? 'GET', params: new URLSearchParams(String(init?.body ?? '')) });
    const hit = answers.find((a) => a.match.test(url));
    if (!hit) return new Response('{"error":{"message":"unexpected"}}', { status: 500 });
    return new Response(JSON.stringify(hit.body), { status: hit.status ?? 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const activeProYear = {
  id: 'sub_on_file',
  status: 'active',
  items: {
    data: [
      { id: 'si_item', price: { product: 'prod_old', unit_amount: 39000, recurring: { interval: 'year' } } },
    ],
  },
  metadata: { workspace_id: WS, cvl_kind: 'plan', cvl_plan: 'pro', cvl_interval: 'year' },
};

/* ---------------------------------------------------------------------- *
 * 1. The client: what we ask Stripe for
 * ---------------------------------------------------------------------- */

// CVL-400 review 8: a live subscription behind a page of ended ones is still found.
describe('getLatestSubscription pages past ended subscriptions', () => {
  it('finds the live one behind 10 ended ones; still more past the cap is unknown', async () => {
    const ended = Array.from({ length: 10 }, (_, i) => ({ ...activeProYear, id: `sub_old_${i}`, status: 'canceled' }));
    let page = 0;
    const fetchImpl = (async () => {
      page += 1;
      return new Response(JSON.stringify(page === 1 ? { data: ended, has_more: true } : { data: [activeProYear], has_more: false }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await getLatestSubscription(STRIPE, 'cus_x', fetchImpl);
    expect(out).toMatchObject({ ok: true, subscription: { id: 'sub_on_file' } });
    const endless = (async () => new Response(JSON.stringify({ data: ended, has_more: true }), { status: 200 })) as unknown as typeof fetch;
    expect(await getLatestSubscription(STRIPE, 'cus_x', endless)).toEqual({ ok: true, unknown: true });
  });
});

describe('getActiveSubscription — the one subscription on file, read from Stripe', () => {
  it('lists the customer’s active subscriptions and reads tier, interval and item off the first', async () => {
    const cap = capture([{ match: /\/v1\/subscriptions\?/, body: { data: [activeProYear] } }]);
    const out = await getActiveSubscription(STRIPE, 'cus_x', cap.fetchImpl);
    expect(out).toEqual({
      ok: true,
      subscription: { id: 'sub_on_file', itemId: 'si_item', plan: 'pro', interval: 'year', visits: null, priceId: null, periodEnd: null, cancelAtPeriodEnd: false, scheduleId: null, referralCode: null },
    });
    expect(cap.calls[0]!.method).toBe('GET');
    const url = new URL(cap.calls[0]!.url);
    expect(url.searchParams.get('customer')).toBe('cus_x');
    expect(url.searchParams.get('status')).toBe('active');
  });

  it('answers null when there is none, and a refusal when Stripe refuses', async () => {
    const none = capture([{ match: /\/v1\/subscriptions\?/, body: { data: [] } }]);
    expect(await getActiveSubscription(STRIPE, 'cus_x', none.fetchImpl)).toEqual({ ok: true, subscription: null });
    const refused = capture([{ match: /\/v1\/subscriptions\?/, status: 401, body: { error: { message: 'bad key' } } }]);
    const out = await getActiveSubscription(STRIPE, 'cus_x', refused.fetchImpl);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.detail).toMatch(/401/);
  });

  it('a subscription whose metadata names no tier we sell is not one of ours', async () => {
    const odd = { ...activeProYear, metadata: { workspace_id: WS, cvl_plan: 'platinum' } };
    const cap = capture([{ match: /\/v1\/subscriptions\?/, body: { data: [odd] } }]);
    expect(await getActiveSubscription(STRIPE, 'cus_x', cap.fetchImpl)).toEqual({ ok: true, subscription: null });
  });
});

describe('changeSubscriptionPlan — one item, re-priced from plans.ts, invoiced now or not at all', () => {
  const req = {
    referralCode: null as string | null,
    subscriptionId: 'sub_on_file',
    itemId: 'si_item',
    plan: 'scale' as const,
    interval: 'year' as const,
    visits: 25_000 as number | null,
    workspaceId: WS,
    actorUserId: null,
  };

  it('creates a product with the tier’s name, then updates the item with inline price_data', async () => {
    const cap = capture([
      { match: /\/v1\/products$/, body: { id: 'prod_new' } },
      { match: /\/v1\/subscriptions\/sub_on_file$/, body: { id: 'sub_on_file', status: 'active' } },
    ]);
    const out = await changeSubscriptionPlan(STRIPE, req, cap.fetchImpl);
    expect(out).toEqual({ ok: true });
    expect(cap.calls.map((c) => c.method)).toEqual(['POST', 'POST']);
    expect(cap.calls[0]!.params.get('name')).toBe('Convertlyft Scale — 25,000 visits a month (yearly)');
    const p = cap.calls[1]!.params;
    expect(p.get('items[0][id]')).toBe('si_item');
    expect(p.get('items[0][price_data][currency]')).toBe('usd');
    expect(p.get('items[0][price_data][product]')).toBe('prod_new');
    expect(p.get('items[0][price_data][unit_amount]')).toBe(String(PLANS.scale.priceUsdYearly * 100));
    expect(p.get('items[0][price_data][recurring][interval]')).toBe('year');
    expect(p.get('proration_behavior')).toBe('always_invoice');
    expect(p.get('payment_behavior')).toBe('error_if_incomplete');
    expect(p.get('metadata[cvl_plan]')).toBe('scale');
    expect(p.get('metadata[cvl_interval]')).toBe('year');
    expect(p.get('metadata[cvl_visits]')).toBe('25000');
    expect(p.get('metadata[workspace_id]')).toBe(WS);
  });

  it('a Scale step is priced from the ladder and named on the product', async () => {
    const cap = capture([
      { match: /\/v1\/products$/, body: { id: 'prod_new' } },
      { match: /\/v1\/subscriptions\/sub_on_file$/, body: { id: 'sub_on_file', status: 'active' } },
    ]);
    await changeSubscriptionPlan(STRIPE, { ...req, visits: 500_000 }, cap.fetchImpl);
    expect(cap.calls[0]!.params.get('name')).toBe('Convertlyft Scale — 500,000 visits a month (yearly)');
    expect(cap.calls[1]!.params.get('items[0][price_data][unit_amount]')).toBe(String(11_990 * 100));
    expect(cap.calls[1]!.params.get('metadata[cvl_visits]')).toBe('500000');
  });

  it('a monthly switch prices the month', async () => {
    const cap = capture([
      { match: /\/v1\/products$/, body: { id: 'prod_new' } },
      { match: /\/v1\/subscriptions\/sub_on_file$/, body: { id: 'sub_on_file', status: 'active' } },
    ]);
    await changeSubscriptionPlan(STRIPE, { ...req, plan: 'pro', interval: 'month', visits: null }, cap.fetchImpl);
    expect(cap.calls[0]!.params.get('name')).toBe('Convertlyft Pro');
    expect(cap.calls[1]!.params.get('items[0][price_data][unit_amount]')).toBe(String(PLANS.pro.priceUsdMonthly * 100));
    expect(cap.calls[1]!.params.get('items[0][price_data][recurring][interval]')).toBe('month');
  });

  it('reports Stripe’s refusal (a declined card) without the request', async () => {
    const cap = capture([
      { match: /\/v1\/products$/, body: { id: 'prod_new' } },
      { match: /\/v1\/subscriptions\/sub_on_file$/, status: 402, body: { error: { message: 'Your card was declined.' } } },
    ]);
    const out = await changeSubscriptionPlan(STRIPE, req, cap.fetchImpl);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.reason).toBe('stripe_refused');
      expect(out.detail).toMatch(/402/);
      expect(out.detail).not.toMatch(/sk_test/);
    }
  });
});

/* ---------------------------------------------------------------------- *
 * 2. The webhook: Stripe’s signed word writes the tier
 * ---------------------------------------------------------------------- */

let db: ConvertlyftDb;
let store: PgDriver;
let ws: string;

function completed(id: string, plan: string, interval: 'month' | 'year', amountTotal: number): string {
  return JSON.stringify({
    id,
    object: 'event',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_fixture',
        object: 'checkout.session',
        mode: 'subscription',
        amount_total: amountTotal,
        currency: 'usd',
        payment_status: 'paid',
        customer: 'cus_fixture',
        metadata: { workspace_id: ws, cvl_kind: 'plan', cvl_plan: plan, cvl_interval: interval },
      },
    },
  });
}

function updated(opts: {
  id: string;
  plan: string;
  interval: 'month' | 'year';
  unitAmount: number;
  status?: string;
  workspaceId?: string;
}): string {
  return JSON.stringify({
    id: opts.id,
    object: 'event',
    type: 'customer.subscription.updated',
    data: {
      object: {
        id: 'sub_fixture',
        object: 'subscription',
        status: opts.status ?? 'active',
        customer: 'cus_fixture',
        items: {
          data: [{ id: 'si_fixture', price: { unit_amount: opts.unitAmount, recurring: { interval: opts.interval } } }],
        },
        metadata: {
          workspace_id: opts.workspaceId ?? ws,
          cvl_kind: 'plan',
          cvl_plan: opts.plan,
          cvl_interval: opts.interval,
        },
      },
    },
  });
}

function deleted(id: string): string {
  return JSON.stringify({
    id,
    object: 'event',
    type: 'customer.subscription.deleted',
    data: { object: { id: 'sub_fixture', object: 'subscription', status: 'canceled', metadata: { workspace_id: ws } } },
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

async function row(): Promise<{ plan: string | null; plan_interval: string | null }> {
  const rows = await store.query<{ plan: string | null; plan_interval: string | null }>(
    'SELECT plan, plan_interval FROM billing_accounts WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)',
    [ws],
  );
  return rows[0]!;
}
async function ledgerCount(): Promise<number> {
  const rows = await store.query<{ n: string }>('SELECT count(*)::text AS n FROM credit_ledger WHERE billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [ws]);
  return Number(rows[0]!.n);
}
async function markers(): Promise<Array<{ event_type: string; applied: string; credits: string }>> {
  return store.query('SELECT event_type, applied, credits::text AS credits FROM stripe_events WHERE workspace_id = $1 ORDER BY received_at, event_id', [ws]);
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  store = db.rawDriver() as unknown as PgDriver;
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  ws = (await db.createWorkspace('changing shop', 'https://shop.example')).workspace_id;
});

// CVL-400 row 11 (OCR CON-760): a schedule created from the subscription and then left
// half-built (the product or the phases refused) stayed attached, unrecorded, and refused every
// later change. It is released before the refusal is returned.
describe('scheduleDowngrade cleans up after itself', () => {
  it('releases the schedule it created when the phases are refused', async () => {
    const cap = capture([
      { match: /\/v1\/subscription_schedules$/, body: { id: 'sched_half', phases: [{ start_date: 1, end_date: 2, items: [{ price: 'price_x' }] }] } },
      { match: /\/v1\/products$/, body: { id: 'prod_y' } },
      { match: /\/v1\/subscription_schedules\/sched_half$/, status: 400, body: { error: { message: 'bad phases' } } },
      { match: /\/v1\/subscription_schedules\/sched_half\/release$/, body: {} },
    ]);
    const out = await scheduleDowngrade(
      STRIPE,
      { referralCode: null, subscriptionId: 'sub_on_file', current: { plan: 'scale', interval: 'month', visits: 100_000 }, to: { plan: 'pro', interval: 'month', visits: null }, workspaceId: WS, actorUserId: null },
      cap.fetchImpl,
    );
    expect(out.ok).toBe(false);
    expect(cap.calls.some((c) => /\/subscription_schedules\/sched_half\/release$/.test(c.url))).toBe(true);
  });
});

describe('the interval rides with the tier', () => {
  it('a completed yearly session records plan AND plan_interval; a cancellation clears both', async () => {
    await deliver(completed('evt_c1', 'pro', 'year', PLANS.pro.priceUsdYearly * 100));
    expect(await row()).toEqual({ plan: 'pro', plan_interval: 'year' });
    await deliver(deleted('evt_d1'));
    expect(await row()).toEqual({ plan: 'free', plan_interval: null });
  });
});

describe('customer.subscription.updated — an upgrade lands as a tier, and nothing else moves', () => {
  it('re-prices the item against plans.ts, writes the tier and interval, records a marker, grants nothing', async () => {
    await deliver(completed('evt_c2', 'pro', 'year', PLANS.pro.priceUsdYearly * 100));
    const before = await ledgerCount();
    const out = await deliver(updated({ id: 'evt_u1', plan: 'scale', interval: 'year', unitAmount: PLANS.scale.priceUsdYearly * 100 }));
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ ok: true, applied: 'plan', credits: 0 });
    expect(await row()).toEqual({ plan: 'scale', plan_interval: 'year' });
    expect(await ledgerCount()).toBe(before);
    const m = await markers();
    expect(m.at(-1)).toEqual({ event_type: 'customer.subscription.updated', applied: 'plan', credits: '0' });
  });

  it('a monthly/yearly switch on the same tier records the new interval', async () => {
    await deliver(completed('evt_c3', 'pro', 'year', PLANS.pro.priceUsdYearly * 100));
    await deliver(updated({ id: 'evt_u2', plan: 'pro', interval: 'month', unitAmount: PLANS.pro.priceUsdMonthly * 100 }));
    expect(await row()).toEqual({ plan: 'pro', plan_interval: 'month' });
  });

  it('refuses an item whose amount is not what plans.ts prices the tier at', async () => {
    await deliver(completed('evt_c4', 'pro', 'year', PLANS.pro.priceUsdYearly * 100));
    const out = await deliver(updated({ id: 'evt_u3', plan: 'scale', interval: 'year', unitAmount: 100 }));
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true, ignored: 'customer.subscription.updated' });
    expect(await row()).toEqual({ plan: 'pro', plan_interval: 'year' });
  });

  it('ignores a subscription that is not active (a change whose invoice did not pay)', async () => {
    await deliver(completed('evt_c5', 'pro', 'year', PLANS.pro.priceUsdYearly * 100));
    const out = await deliver(updated({ id: 'evt_u4', plan: 'scale', interval: 'year', unitAmount: PLANS.scale.priceUsdYearly * 100, status: 'incomplete' }));
    expect(out.body).toMatchObject({ ok: true, ignored: 'customer.subscription.updated' });
    expect(await row()).toEqual({ plan: 'pro', plan_interval: 'year' });
  });

  it('an update that changes nothing we store (a renewal) is acknowledged without a marker', async () => {
    await deliver(completed('evt_c6', 'pro', 'year', PLANS.pro.priceUsdYearly * 100));
    const n = (await markers()).length;
    const out = await deliver(updated({ id: 'evt_u5', plan: 'pro', interval: 'year', unitAmount: PLANS.pro.priceUsdYearly * 100 }));
    expect(out.body).toMatchObject({ ok: true, ignored: 'customer.subscription.updated' });
    expect((await markers()).length).toBe(n);
  });

  it('a redelivery is a duplicate', async () => {
    await deliver(completed('evt_c7', 'pro', 'year', PLANS.pro.priceUsdYearly * 100));
    const raw = updated({ id: 'evt_u6', plan: 'scale', interval: 'year', unitAmount: PLANS.scale.priceUsdYearly * 100 });
    await deliver(raw);
    // Re-set the tier so the second delivery WOULD change something if it ran
    // (0268: a step may only sit beside 'scale', so it is cleared with the tier).
    await store.exec(`UPDATE billing_accounts SET plan = 'pro', plan_visits = NULL WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [ws]);
    expect((await deliver(raw)).body).toEqual({ ok: true, duplicate: true });
    expect((await row()).plan).toBe('pro');
  });
});

/* ---------------------------------------------------------------------- *
 * 3. The routes
 * ---------------------------------------------------------------------- */

describe('POST /connect/billing/change and the checkout guard', () => {
  let rdb: ConvertlyftDb;
  let driver: PgDriver;
  let rws: string;
  let server: Server;
  let base: string;
  let owner: Principal;
  let member: Principal;
  let stripeCalls: Array<{ url: string; method: string; params: URLSearchParams; key?: string | null }> = [];
  /** CVL-400 review: the update call rejects like a real AbortSignal timeout. */
  let updateTimesOut = false;
  let timeoutLands = false;
  /** CVL-400 review 3: the schedule release / the restore get no answer. */
  let releaseTimesOut = false;
  let restoreTimesOut = false;
  /** Review 4 🔴2: the release never landed — Stripe still shows the schedule. */
  let scheduleStays = false;
  /** Review 7: the restore refused with a plain 400 (not "no such subscription"). */
  let restore400 = false;
  let onFile: unknown[] = [];
  let updateStatus = 200;
  let restoreRefused = false;
  /** CVL-400 review: Stripe applies the change, then the answer is lost (a timeout). */
  let appliedThenLost = false;
  let rereadFails = false;

  const post = (path: string, body: unknown, headers: Record<string, string>) =>
    fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });

  beforeAll(async () => {
    rdb = await ConvertlyftDb.openInMemory();
    driver = rdb.rawDriver() as unknown as PgDriver;
    rws = (await rdb.createWorkspace('theirs', 'https://a.example')).workspace_id;
    owner = await seedPrincipal(rdb, 'owner2@example.com');
    member = await seedPrincipal(rdb, 'member2@example.com');
    await grant(rdb, rws, owner, 'owner');
    await grant(rdb, rws, member, 'member');
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      stripeCalls.push({ url: u, method: init?.method ?? 'GET', params: new URLSearchParams(String(init?.body ?? '')), key: new Headers(init?.headers).get('Idempotency-Key') });
      if (updateTimesOut && init?.method === 'POST' && /\/v1\/subscriptions\/sub_on_file$/.test(u)) {
        if (timeoutLands) onFile = [{ ...activeProYear, metadata: { ...activeProYear.metadata, workspace_id: rws, cvl_plan: 'scale' } }];
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }
      if (/\/v1\/subscriptions\?/.test(u) && rereadFails && stripeCalls.some((c) => c.method === 'POST' && /\/subscriptions\/sub_on_file$/.test(c.url))) return new Response('{}', { status: 500 });
      if (/\/v1\/subscriptions\?/.test(u)) {
        // Honours the status filter, as Stripe does: `active` lists only active ones.
        const wanted = new URL(u).searchParams.get('status');
        const data = (onFile as Array<{ status?: string }>).filter((o) => wanted !== 'active' || (o.status ?? 'active') === 'active');
        return new Response(JSON.stringify({ data }), { status: 200 });
      }
      if (/\/v1\/products$/.test(u)) return new Response(JSON.stringify({ id: 'prod_new' }), { status: 200 });
      if (/\/v1\/subscriptions\/sub_on_file$/.test(u) && appliedThenLost) {
        onFile = [{ ...activeProYear, items: { data: [{ id: 'si_item', price: { product: 'prod_new', unit_amount: 99000, recurring: { interval: 'year' } } }] }, metadata: { ...activeProYear.metadata, workspace_id: rws, cvl_plan: 'scale' } }];
        return new Response('upstream timeout', { status: 504 });
      }
      if (/\/v1\/subscriptions\/sub_forbidden$/.test(u)) return new Response(JSON.stringify({ error: { message: 'Invalid API key', type: 'invalid_request_error' } }), { status: 403 });
      if (/\/v1\/subscriptions\/sub_ended$/.test(u)) return new Response(JSON.stringify({ id: 'sub_ended', status: 'canceled', metadata: {} }), { status: 200 });
      if (/\/v1\/subscriptions\/sub_gone$/.test(u)) return new Response(JSON.stringify({ error: { message: 'No such subscription', code: 'resource_missing' } }), { status: 404 });
      // Review 3: the restore reads the subscription first (is anything scheduled there now?).
      if (/\/v1\/subscriptions\/sub_on_file$/.test(u) && (init?.method ?? 'GET') === 'GET') {
        return new Response(JSON.stringify({ ...(onFile[0] as object), schedule: scheduleStays ? 'sched_old' : null }), { status: 200 });
      }
      if (/\/v1\/subscriptions\/sub_on_file$/.test(u)) {
        return new Response(
          updateStatus === 200 ? JSON.stringify({ id: 'sub_on_file', status: 'active' }) : JSON.stringify({ error: { message: 'Your card was declined.' } }),
          { status: updateStatus },
        );
      }
      if (/\/checkout\/sessions$/.test(u)) return new Response(JSON.stringify({ id: 'cs_new', url: 'https://checkout.stripe.com/x' }), { status: 200 });
      // CVL-400: the schedule a change releases, and the one a failed change puts back.
      if (/\/v1\/subscription_schedules\/[^/]+\/release$/.test(u)) {
        if (releaseTimesOut) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        return new Response('{}', { status: 200 });
      }
      if (restoreTimesOut && /\/v1\/subscription_schedules$/.test(u)) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      if (/\/v1\/subscription_schedules$/.test(u)) {
        // Review 6: only Stripe's "no such subscription" clears the note; any other refusal holds it.
        if (restore400) return new Response(JSON.stringify({ error: { message: 'Invalid phases' } }), { status: 400 });
        if (restoreRefused) return new Response(JSON.stringify({ error: { message: 'No such subscription', code: 'resource_missing' } }), { status: 404 });
        return new Response(JSON.stringify({ id: 'sched_restored', phases: [{ start_date: 1_790_000_000, end_date: 1_821_536_000, items: [{ price: 'price_on_file' }] }] }), { status: 200 });
      }
      if (/\/v1\/subscription_schedules\/sched_restored$/.test(u)) return new Response(JSON.stringify({ id: 'sched_restored' }), { status: 200 });
      return new Response('{}', { status: 500 });
    }) as unknown as typeof fetch;
    server = createConnectServer({
      env: { ...AUTHZ_ENV, CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: TEST_WHSEC },
      store: driver,
      fetchImpl,
      // This block pins what the routes do once paid plans are OPEN. The
      // early-access position is `billing-early-access.test.ts`.
      paidPlansOpen: true,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rdb.close();
  });
  beforeEach(async () => {
    stripeCalls = [];
    onFile = [{ ...activeProYear, metadata: { ...activeProYear.metadata, workspace_id: rws } }];
    updateStatus = 200;
    restoreRefused = false;
    appliedThenLost = false;
    rereadFails = false;
    updateTimesOut = false;
    timeoutLands = false;
    releaseTimesOut = false;
    restoreTimesOut = false;
    scheduleStays = false;
    restore400 = false;
    await driver.exec(`UPDATE billing_accounts SET plan_change_at = NULL, plan_change_to = NULL, plan_change_move = NULL, plan_change_held_since = NULL WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [rws]);
    await driver.exec(`UPDATE billing_accounts SET stripe_customer_id = 'cus_onfile', plan = 'pro', plan_interval = 'year' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [rws]);
  });

  const change = (body: Record<string, unknown>, who = as(owner)) => post('/connect/billing/change', { ws: rws, ...body }, who);

  it('is owner-only: 403 for a member, 401 anonymous, and Stripe is never asked', async () => {
    expect((await change({ plan: 'scale', interval: 'year' }, as(member))).status).toBe(403);
    expect((await change({ plan: 'scale', interval: 'year' }, anonymous)).status).toBe(401);
    expect(stripeCalls).toHaveLength(0);
  });

  it('refuses a purchase that is not a paid tier', async () => {
    expect((await change({ plan: 'free', interval: 'year' })).status).toBe(400);
    expect((await change({ plan: 'scale', interval: 'weekly' })).status).toBe(400);
  });

  it('409 no_customer when no Checkout has ever completed', async () => {
    await driver.exec('UPDATE billing_accounts SET stripe_customer_id = NULL WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [rws]);
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'no_customer' });
  });

  it('409 no_subscription when Stripe has nothing active for the customer', async () => {
    onFile = [];
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'no_subscription' });
  });

  it('409 same_plan when tier and interval are what is on file', async () => {
    const res = await change({ plan: 'pro', interval: 'year' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'same_plan' });
  });

  it('409 downgrade for a cheaper tier or a smaller Scale step, whatever the interval', async () => {
    // [removed when published: a note that named a real site or a private business detail]
    onFile = [{
      ...activeProYear,
      items: { data: [{ id: 'si_item', price: { product: 'prod_old', unit_amount: 199_000, recurring: { interval: 'year' } } }] },
      metadata: { workspace_id: rws, cvl_kind: 'plan', cvl_plan: 'scale', cvl_interval: 'year', cvl_visits: '50000' },
    }];
    const res = await change({ plan: 'pro', interval: 'year' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'downgrade' });
    expect((await change({ plan: 'pro', interval: 'month' })).status).toBe(409);
    expect((await change({ plan: 'scale', interval: 'year', visits: 25_000 })).status).toBe(409);
    // The same step at the same interval is the plan on file; a bigger step is a change.
    expect(await (await change({ plan: 'scale', interval: 'year', visits: 50_000 })).json()).toEqual({ error: 'same_plan' });
    expect(stripeCalls.filter((c) => c.method === 'POST')).toHaveLength(0);
    const up = await change({ plan: 'scale', interval: 'year', visits: 100_000 });
    expect(up.status).toBe(200);
    expect(await up.json()).toEqual({ ok: true, plan: 'scale', interval: 'year', visits: 100_000 });
    const update = stripeCalls.find((c) => /\/v1\/subscriptions\/sub_on_file$/.test(c.url));
    expect(update?.params.get('items[0][price_data][unit_amount]')).toBe(String(3_290 * 100));
    expect(update?.params.get('metadata[cvl_visits]')).toBe('100000');
  });

  it('an upgrade asks Stripe to update the subscription on file, and writes NO tier itself', async () => {
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, plan: 'scale', interval: 'year', visits: 25_000 });
    const update = stripeCalls.find((c) => /\/v1\/subscriptions\/sub_on_file$/.test(c.url));
    expect(update?.params.get('items[0][id]')).toBe('si_item');
    expect(update?.params.get('items[0][price_data][unit_amount]')).toBe(String(PLANS.scale.priceUsdYearly * 100));
    expect(update?.params.get('metadata[cvl_actor]')).toBe(owner.userId);
    const rows = await driver.query<{ plan: string }>('SELECT plan FROM billing_accounts WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [rws]);
    expect(rows[0]!.plan).toBe('pro');
  });

  it('a monthly/yearly switch on the same tier is a change, not a same_plan', async () => {
    const res = await change({ plan: 'pro', interval: 'month' });
    expect(res.status).toBe(200);
    const update = stripeCalls.find((c) => /\/v1\/subscriptions\/sub_on_file$/.test(c.url));
    expect(update?.params.get('items[0][price_data][recurring][interval]')).toBe('month');
  });

  // CVL-400 row 11 (OCR CON-284): the change releases a pending downgrade's schedule first
  // (R8 A — Stripe will not re-price a scheduled subscription). A declined card then lost the
  // downgrade the owner had asked for. It is put back, and its note with it.
  it('a declined change puts the pending downgrade back: schedule re-created, note restored', async () => {
    onFile = [{ ...activeProYear, schedule: 'sched_old', metadata: { ...activeProYear.metadata, workspace_id: rws } }];
    await setPendingChange(driver, rws, { plan: 'pro', interval: 'month', visits: null }, 'sched_old');
    updateStatus = 402;
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(res.status).toBe(502);
    expect(stripeCalls.some((c) => /\/subscription_schedules\/sched_old\/release$/.test(c.url))).toBe(true);
    const created = stripeCalls.find((c) => /\/v1\/subscription_schedules$/.test(c.url));
    expect(created?.params.get('from_subscription')).toBe('sub_on_file');
    const state = await getSubscriptionState(driver, rws);
    expect(state.pending).toEqual({ plan: 'pro', interval: 'month', visits: null });
    expect(state.scheduleId).toBe('sched_restored');
  });

  // CVL-400 review (HIGH): a lost answer is not a refusal. Stripe may have applied (and charged) the
  // upgrade; putting the old downgrade back would undo it at period end.
  it('a change whose answer is lost after Stripe applied it puts nothing back and completes the move', async () => {
    const [acct] = await driver.query<{ id: string }>('SELECT billing_account_id AS id FROM workspaces WHERE id = $1', [rws]);
    const [mv] = await driver.query<{ id: string }>(
      `INSERT INTO price_book_moves (billing_account_id, kind, from_version, to_version, from_plan, to_plan, to_interval, effective_at, stripe_subscription_id, status)
       VALUES ($1, 'publish', 1, 1, 'pro', 'pro', 'year', now() + interval '30 days', 'sub_on_file', 'pending') RETURNING id::text`, [acct!.id]);
    onFile = [{ ...activeProYear, schedule: 'sched_old', metadata: { ...activeProYear.metadata, workspace_id: rws } }];
    await setPendingChange(driver, rws, { plan: 'pro', interval: 'month', visits: null }, 'sched_old');
    appliedThenLost = true;
    expect((await change({ plan: 'scale', interval: 'year' })).status).toBe(200);
    expect(stripeCalls.some((c) => /\/v1\/subscription_schedules$/.test(c.url))).toBe(false);
    expect((await getSubscriptionState(driver, rws)).pending).toBeNull();
    expect((await driver.query<{ status: string }>('SELECT status FROM price_book_moves WHERE id = $1::uuid', [mv!.id]))[0]!.status).toBe('applied');
  });

  it('a change whose outcome cannot be read puts nothing back and says so: 502 change_unconfirmed', async () => {
    onFile = [{ ...activeProYear, schedule: 'sched_old', metadata: { ...activeProYear.metadata, workspace_id: rws } }];
    await setPendingChange(driver, rws, { plan: 'pro', interval: 'month', visits: null }, 'sched_old');
    appliedThenLost = true;
    rereadFails = true;
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'change_unconfirmed' });
    expect(stripeCalls.some((c) => /\/v1\/subscription_schedules$/.test(c.url))).toBe(false);
  });

  it('409 cancel_pending, with the end date, when the plan is set to end; Stripe is not asked to change it', async () => {
    onFile = [{ ...activeProYear, cancel_at_period_end: true, current_period_end: 1_821_536_000, metadata: { ...activeProYear.metadata, workspace_id: rws } }];
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'cancel_pending', period_end: new Date(1_821_536_000 * 1000).toISOString() });
    expect(stripeCalls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  // CVL-400 review (🔴2): two tabs, one charge.
  it('a second change while one is in flight is a 409, and Stripe is never asked', async () => {
    await driver.exec(`UPDATE billing_accounts SET plan_change_at = now(), plan_change_to = 'scale/year/null' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [rws]);
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'change_in_flight' });
    expect(stripeCalls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('the update carries one Idempotency-Key per attempt, and the marker is cleared after', async () => {
    expect((await change({ plan: 'scale', interval: 'year' })).status).toBe(200);
    const update = stripeCalls.find((c) => c.method === 'POST' && /\/v1\/subscriptions\/sub_on_file$/.test(c.url));
    expect(update?.key).toMatch(new RegExp(`^cvl-change-${rws}-\\d+-update$`));
    const [m] = await driver.query<{ at: string | null }>('SELECT plan_change_at::text AS at FROM billing_accounts WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [rws]);
    expect(m!.at).toBeNull();
  });

  // 🔴1/🔴3: a lost answer keeps the owner's downgrade on file and says so; the marker stays for reconcile.
  it('a real timeout with an unreadable outcome keeps the pending downgrade and the marker, and says so', async () => {
    onFile = [{ ...activeProYear, schedule: 'sched_old', metadata: { ...activeProYear.metadata, workspace_id: rws } }];
    await setPendingChange(driver, rws, { plan: 'pro', interval: 'month', visits: null }, 'sched_old');
    updateTimesOut = true;
    rereadFails = true;
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'change_unconfirmed', pending_kept: true, schedule_released: true });
    expect((await getSubscriptionState(driver, rws)).pending).toEqual({ plan: 'pro', interval: 'month', visits: null });
    const [m] = await driver.query<{ to: string | null }>('SELECT plan_change_to AS to FROM billing_accounts WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [rws]);
    expect(m!.to).toBe('scale/year/25000');
  });

  it('a real timeout whose change landed (the re-read shows the new tier) is applied', async () => {
    updateTimesOut = true;
    timeoutLands = true;
    expect((await change({ plan: 'scale', interval: 'year' })).status).toBe(200);
    expect(stripeCalls.some((c) => /\/v1\/subscription_schedules$/.test(c.url))).toBe(false);
  });

  const marker = async () => (await driver.query<{ to: string | null }>('SELECT plan_change_to AS to FROM billing_accounts WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [rws]))[0]!.to;

  // Review 3 🔴1: a release with no answer may have landed — never "failed", the marker stays.
  it('a schedule release with no answer is unconfirmed: note and marker kept, Stripe not charged', async () => {
    onFile = [{ ...activeProYear, schedule: 'sched_old', metadata: { ...activeProYear.metadata, workspace_id: rws } }];
    await setPendingChange(driver, rws, { plan: 'pro', interval: 'month', visits: null }, 'sched_old');
    releaseTimesOut = true;
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'change_unconfirmed', pending_kept: true, schedule_released: 'unknown' });
    expect(stripeCalls.some((c) => c.method === 'POST' && /\/v1\/subscriptions\/sub_on_file$/.test(c.url))).toBe(false);
    expect(await marker()).not.toBeNull();
    expect((await getSubscriptionState(driver, rws)).pending).not.toBeNull();
  });

  // Review 3 🔴2: a restore with no answer may have landed — the note is never cleared on a guess.
  it('a declined change whose restore gets no answer keeps the note and the marker', async () => {
    onFile = [{ ...activeProYear, schedule: 'sched_old', metadata: { ...activeProYear.metadata, workspace_id: rws } }];
    await setPendingChange(driver, rws, { plan: 'pro', interval: 'month', visits: null }, 'sched_old');
    updateStatus = 402;
    restoreTimesOut = true;
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'change_unconfirmed', pending_kept: true });
    expect((await getSubscriptionState(driver, rws)).pending).toEqual({ plan: 'pro', interval: 'month', visits: null });
    expect(await marker()).not.toBeNull();
  });

  // Review 4 🔴2: a refused change whose release never landed — Stripe still holds the schedule —
  // keeps the price move pending (Stripe applies it at renewal) and records the note on that schedule.
  it('a refused change with the schedule still on the subscription keeps the move pending', async () => {
    const [acct] = await driver.query<{ id: string }>('SELECT billing_account_id AS id FROM workspaces WHERE id = $1', [rws]);
    const [mv] = await driver.query<{ id: string }>(
      `INSERT INTO price_book_moves (billing_account_id, kind, from_version, to_version, from_plan, to_plan, to_interval, effective_at, stripe_subscription_id, status)
       VALUES ($1, 'publish', 1, 1, 'pro', 'pro', 'year', now() + interval '30 days', 'sub_on_file', 'pending') RETURNING id::text`, [acct!.id]);
    onFile = [{ ...activeProYear, schedule: 'sched_old', metadata: { ...activeProYear.metadata, workspace_id: rws } }];
    await setPendingChange(driver, rws, { plan: 'pro', interval: 'month', visits: null }, 'sched_old');
    updateStatus = 402;
    scheduleStays = true;
    expect((await change({ plan: 'scale', interval: 'year' })).status).toBe(502);
    expect((await driver.query<{ status: string }>('SELECT status FROM price_book_moves WHERE id = $1::uuid', [mv!.id]))[0]!.status).toBe('pending');
    expect((await getSubscriptionState(driver, rws)).scheduleId).toBe('sched_old');
    expect(stripeCalls.some((c) => /\/v1\/subscription_schedules$/.test(c.url))).toBe(false);
    await driver.exec('DELETE FROM price_book_moves WHERE id = $1::uuid', [mv!.id]); // one pending move per account
  });

  // Review 5 🔴: Stripe saying for certain the stored subscription does not exist is moot, not 502 forever.
  it('a stale marker on a subscription Stripe 404s is settled as moot', async () => {
    const [acct] = await driver.query<{ id: string }>('SELECT billing_account_id AS id FROM workspaces WHERE id = $1', [rws]);
    await setPendingChange(driver, rws, { plan: 'pro', interval: 'month', visits: null }, 'sched_old');
    // Gone on Stripe, and the customer has no other live subscription: moot (review 7: a live one would decide).
    onFile = [];
    await driver.exec(`UPDATE billing_accounts SET plan_change_at = now() - interval '10 minutes', plan_change_to = 'scale/year/25000', stripe_subscription_id = 'sub_gone' WHERE id = $1`, [acct!.id]);
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(await res.json()).toMatchObject({ error: 'previous_change_reconciled', outcome: 'refused' });
    expect((await getSubscriptionState(driver, rws)).pending).toBeNull();
    await driver.exec(`UPDATE billing_accounts SET stripe_subscription_id = NULL WHERE id = $1`, [acct!.id]);
  });

  // Review 6 🔴: only "no such subscription" is moot. A 403 (a rotated key, our bug) HOLDS the change.
  it('a stale marker where Stripe answers 403 is held, never dropped, and ops is told', async () => {
    const [acct] = await driver.query<{ id: string }>('SELECT billing_account_id AS id FROM workspaces WHERE id = $1', [rws]);
    await setPendingChange(driver, rws, { plan: 'pro', interval: 'month', visits: null }, 'sched_old');
    await driver.exec(`UPDATE billing_accounts SET plan_change_at = now() - interval '10 minutes', plan_change_to = 'scale/year/25000', stripe_subscription_id = 'sub_forbidden' WHERE id = $1`, [acct!.id]);
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'change_unconfirmed', pending_kept: true });
    expect((await getSubscriptionState(driver, rws)).pending).toEqual({ plan: 'pro', interval: 'month', visits: null });
    const held = async () => (await driver.query<{ at: string | null; since: string | null }>('SELECT plan_change_at::text AS at, plan_change_held_since::text AS since FROM billing_accounts WHERE id = $1', [acct!.id]))[0]!;
    const first = await held();
    expect(first.at).not.toBeNull();
    expect(first.since).not.toBeNull();
    // A later reclaim refreshes plan_change_at, never the first hold time (the 24 h page reads that).
    await driver.exec(`UPDATE billing_accounts SET plan_change_at = now() - interval '10 minutes' WHERE id = $1`, [acct!.id]);
    expect((await change({ plan: 'scale', interval: 'year' })).status).toBe(502);
    expect((await held()).since).toBe(first.since);
    await driver.exec(`UPDATE billing_accounts SET stripe_subscription_id = NULL WHERE id = $1`, [acct!.id]);
  });

  it('no id on file, the newest subscription past_due (not active): still read and settled', async () => {
    const [acct] = await driver.query<{ id: string }>('SELECT billing_account_id AS id FROM workspaces WHERE id = $1', [rws]);
    onFile = [{ ...activeProYear, status: 'past_due', metadata: { ...activeProYear.metadata, workspace_id: rws, cvl_plan: 'scale', cvl_visits: '25000' } }];
    await driver.exec(`UPDATE billing_accounts SET plan_change_at = now() - interval '10 minutes', plan_change_to = 'scale/year/25000', stripe_subscription_id = NULL WHERE id = $1`, [acct!.id]);
    const res = await change({ plan: 'scale', interval: 'month' });
    expect(await res.json()).toMatchObject({ error: 'previous_change_reconciled', outcome: 'applied' });
  });

  // Review 7 🟡: the subscription on file ended, but the customer has a NEW live one: not moot — the
  // newest live subscription decides, so its note is kept.
  it('an ended subscription on file defers to the customer\'s newest live one', async () => {
    const [acct] = await driver.query<{ id: string }>('SELECT billing_account_id AS id FROM workspaces WHERE id = $1', [rws]);
    onFile = [{ ...activeProYear, metadata: { ...activeProYear.metadata, workspace_id: rws, cvl_plan: 'scale', cvl_visits: '25000' } }];
    await driver.exec(`UPDATE billing_accounts SET plan_change_at = now() - interval '10 minutes', plan_change_to = 'scale/year/25000', stripe_subscription_id = 'sub_ended' WHERE id = $1`, [acct!.id]);
    const res = await change({ plan: 'scale', interval: 'month' });
    expect(await res.json()).toMatchObject({ error: 'previous_change_reconciled', outcome: 'applied' });
    await driver.exec(`UPDATE billing_accounts SET stripe_subscription_id = NULL WHERE id = $1`, [acct!.id]);
  });

  // Review 7: a restore Stripe refuses with a plain 400 is NOT "gone": the note and the marker stay.
  it('a restore refused with a 400 keeps the note and the marker', async () => {
    onFile = [{ ...activeProYear, schedule: 'sched_old', metadata: { ...activeProYear.metadata, workspace_id: rws } }];
    await setPendingChange(driver, rws, { plan: 'pro', interval: 'month', visits: null }, 'sched_old');
    updateStatus = 402;
    restore400 = true;
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'change_unconfirmed', pending_kept: true });
    expect((await getSubscriptionState(driver, rws)).pending).toEqual({ plan: 'pro', interval: 'month', visits: null });
    const [m] = await driver.query<{ since: string | null }>('SELECT plan_change_held_since::text AS since FROM billing_accounts WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [rws]);
    expect(m!.since).not.toBeNull();
  });

  // Review 5 🟡: no id on file is resolved by the customer, not assumed moot.
  it('a stale marker with no subscription id on file is resolved through the customer', async () => {
    const [acct] = await driver.query<{ id: string }>('SELECT billing_account_id AS id FROM workspaces WHERE id = $1', [rws]);
    onFile = [{ ...activeProYear, metadata: { ...activeProYear.metadata, workspace_id: rws, cvl_plan: 'scale', cvl_visits: '25000' } }];
    await driver.exec(`UPDATE billing_accounts SET plan_change_at = now() - interval '10 minutes', plan_change_to = 'scale/year/25000', stripe_subscription_id = NULL WHERE id = $1`, [acct!.id]);
    const res = await change({ plan: 'scale', interval: 'month' });
    expect(await res.json()).toMatchObject({ error: 'previous_change_reconciled', outcome: 'applied' });
  });

  it('a stale marker (an answer that never came) is reconciled from Stripe before anything else', async () => {
    const [acct] = await driver.query<{ id: string }>('SELECT billing_account_id AS id FROM workspaces WHERE id = $1', [rws]);
    const [mv] = await driver.query<{ id: string }>(
      `INSERT INTO price_book_moves (billing_account_id, kind, from_version, to_version, from_plan, to_plan, to_interval, effective_at, stripe_subscription_id, status)
       VALUES ($1, 'publish', 1, 1, 'pro', 'pro', 'year', now() + interval '30 days', 'sub_on_file', 'pending') RETURNING id::text`, [acct!.id]);
    // Stripe shows scale/year: the earlier change to scale/year landed.
    onFile = [{ ...activeProYear, metadata: { ...activeProYear.metadata, workspace_id: rws, cvl_plan: 'scale', cvl_visits: '25000' } }];
    await setPendingChange(driver, rws, { plan: 'pro', interval: 'month', visits: null }, null);
    await driver.exec(`UPDATE billing_accounts SET plan_change_at = now() - interval '10 minutes', plan_change_to = 'scale/year/25000', plan_change_move = $2::uuid, stripe_subscription_id = 'sub_on_file' WHERE id = $1`, [acct!.id, mv!.id]);
    const res = await change({ plan: 'scale', interval: 'month' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'previous_change_reconciled', outcome: 'applied' });
    expect((await driver.query<{ status: string }>('SELECT status FROM price_book_moves WHERE id = $1::uuid', [mv!.id]))[0]!.status).toBe('applied');
    expect((await getSubscriptionState(driver, rws)).pending).toBeNull();
    expect(stripeCalls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('a downgrade that cannot be put back is said, not silent: pending_restored false', async () => {
    onFile = [{ ...activeProYear, schedule: 'sched_old', metadata: { ...activeProYear.metadata, workspace_id: rws } }];
    await setPendingChange(driver, rws, { plan: 'pro', interval: 'month', visits: null }, 'sched_old');
    updateStatus = 402;
    restoreRefused = true;
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'change_failed', pending_restored: false });
    expect((await getSubscriptionState(driver, rws)).pending).toBeNull();
  });

  it('a released price book move is marked failed when the change does not go through, and applied when it does', async () => {
    const [acct] = await driver.query<{ id: string }>('SELECT billing_account_id AS id FROM workspaces WHERE id = $1', [rws]);
    const move = async () => (await driver.query<{ id: string }>(
      `INSERT INTO price_book_moves (billing_account_id, kind, from_version, to_version, from_plan, to_plan, to_interval, effective_at, stripe_subscription_id, status)
       VALUES ($1, 'publish', 1, 1, 'pro', 'pro', 'year', now() + interval '30 days', 'sub_on_file', 'pending') RETURNING id::text`, [acct!.id]))[0]!.id;
    const statusOf = async (id: string) => (await driver.query<{ status: string }>('SELECT status FROM price_book_moves WHERE id = $1::uuid', [id]))[0]!.status;
    onFile = [{ ...activeProYear, schedule: 'sched_old', metadata: { ...activeProYear.metadata, workspace_id: rws } }];
    updateStatus = 402;
    const declined = await move();
    await change({ plan: 'scale', interval: 'year' });
    expect(await statusOf(declined)).toBe('failed');
    updateStatus = 200;
    stripeCalls = [];
    const paid = await move();
    expect((await change({ plan: 'scale', interval: 'year' })).status).toBe(200);
    // CVL-400 CF-06 (owner 2026-10-21): the change completes the move instead of cancelling it.
    expect(await statusOf(paid)).toBe('applied');
    // A change that went through re-creates nothing.
    expect(stripeCalls.some((c) => /\/v1\/subscription_schedules$/.test(c.url))).toBe(false);
  });

  // CVL-400 CF-06 (owner 2026-10-21): a change during a price-increase notice is priced at the
  // version the pending move goes to, not the old pin — it no longer cancels the increase.
  it('a change during a notice is priced at the new book, named on the item', async () => {
    if ((await driver.query('SELECT 1 FROM price_book_versions WHERE version = 2')).length === 0) {
      await driver.exec(`INSERT INTO price_book_versions (version, label, status, based_on, credit_multiplier, pack_credits, pack_usd, field_modes, source)
        SELECT 2, 'v2', 'draft', 1, credit_multiplier, pack_credits, pack_usd, field_modes, 'admin' FROM price_book_versions WHERE version = 1`);
      await driver.exec(`INSERT INTO price_book_plans SELECT 2, plan, step_visits, legacy, price_usd_monthly,
        CASE WHEN plan = 'scale' THEN price_usd_yearly + 100 ELSE price_usd_yearly END, credits_per_month, visits_per_month, pages_per_month, event_retention_months
        FROM price_book_plans WHERE version = 1`);
      await driver.exec(`UPDATE price_book_versions SET status = 'published', published_at = now(), effective_at = now(), grandfather = true WHERE version = 2`);
    }
    const [acct] = await driver.query<{ id: string }>('SELECT billing_account_id AS id FROM workspaces WHERE id = $1', [rws]);
    await driver.exec(
      `INSERT INTO price_book_moves (billing_account_id, kind, from_version, to_version, from_plan, to_plan, to_interval, effective_at, stripe_subscription_id, status)
       VALUES ($1, 'publish', 1, 2, 'pro', 'pro', 'year', now() + interval '30 days', 'sub_on_file', 'pending')`, [acct!.id]);
    onFile = [{ ...activeProYear, schedule: 'sched_old', metadata: { ...activeProYear.metadata, workspace_id: rws } }];
    expect((await change({ plan: 'scale', interval: 'year' })).status).toBe(200);
    const update = stripeCalls.find((c) => /\/v1\/subscriptions\/sub_on_file$/.test(c.url) && c.method === 'POST');
    expect(update?.params.get('metadata[cvl_price_version]')).toBe('2');
    const [v1] = await driver.query<{ y: string }>("SELECT price_usd_yearly::text AS y FROM price_book_plans WHERE version = 1 AND plan = 'scale' AND step_visits IS NOT DISTINCT FROM (SELECT min(step_visits) FROM price_book_plans WHERE version = 1 AND plan = 'scale')");
    expect(Number(update?.params.get('items[0][price_data][unit_amount]'))).toBe(Math.round((Number(v1!.y) + 100) * 100));
  });

  it('502 change_failed carrying Stripe’s sentence when the invoice does not pay', async () => {
    updateStatus = 402;
    const res = await change({ plan: 'scale', interval: 'year' });
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string; detail: string };
    expect(body.error).toBe('change_failed');
    expect(body.detail).toMatch(/declined/);
  });

  it('POST /checkout refuses a TIER while a subscription is on file, and sells no pack', async () => {
    const tier = await post('/connect/billing/checkout', { ws: rws, kind: 'plan', plan: 'scale', interval: 'year', price_version: 1 }, as(owner));
    expect(tier.status).toBe(409);
    expect(await tier.json()).toEqual({ error: 'plan_on_file' });
    expect(stripeCalls.some((c) => /\/checkout\/sessions$/.test(c.url))).toBe(false);
    // guard: CVL-448 (a) — no credit pack is sold, switch or not, so it never reaches a Stripe session.
    const packs = await post('/connect/billing/checkout', { ws: rws, kind: 'topup', packs: 2, price_version: 1 }, as(owner));
    expect(packs.status).toBe(409);
    expect(await packs.json()).toEqual({ error: 'packs_not_sold' });
    expect(stripeCalls.some((c) => /\/checkout\/sessions$/.test(c.url))).toBe(false);
  });

  it('POST /checkout still sells a tier when the customer has no active subscription', async () => {
    onFile = [];
    const res = await post('/connect/billing/checkout', { ws: rws, kind: 'plan', plan: 'scale', interval: 'year', price_version: 1 }, as(owner));
    expect(res.status).toBe(200);
  });

  it('GET /connect/billing carries the interval on file beside the plan', async () => {
    const body = (await (await get(`/connect/billing?ws=${rws}`, as(owner))).json()) as { plan: { key: string; interval: string | null } };
    expect(body.plan.key).toBe('pro');
    expect(body.plan.interval).toBe('year');
  });
});
