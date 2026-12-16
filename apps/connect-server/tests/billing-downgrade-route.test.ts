import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { PLANS, SCALE_STEPS } from '../../../packages/db/src/plans.ts';
import { PAYMENT_GRACE_DAYS } from '../../../packages/db/src/billing-policy.ts';
import { getSubscriptionState, markPaymentFailed, recordSubscriptionPeriod, setPendingChange } from '../../../packages/db/src/workspace-plan.ts';
import { stripeEnv } from '../lib/stripe-env.ts';
import { getActiveSubscription } from '../lib/stripe-client.ts';
import { planChangeVerdict, releaseSchedule, scheduleDowngrade, setCancelAtPeriodEnd } from '../lib/stripe-subscription.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * THE DOWNGRADE FLOW (pricing spec §5.6) and "keep my plan".
 *
 * A cheaper tier never applies now: the owner keeps what they paid for until
 * the period ends. To Free that is Stripe's `cancel_at_period_end`; to a
 * cheaper paid tier it is a Stripe subscription SCHEDULE — the current phase
 * runs to the period end, the next phase carries the new tier's inline price
 * and OUR metadata, so when it starts Stripe sends `customer.subscription.updated`
 * and the webhook records the tier exactly as it does an upgrade. The route
 * writes the NOTE (pending_plan + the schedule id) and the survey; the plan
 * column stays the webhook's. "Keep" releases the schedule or un-cancels.
 * Shapes probed against Stripe's test API on 2026-10-12.
 */

const TEST_WHSEC = 'whsec_localonly_0000000000000000';
const STRIPE = stripeEnv({ CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: TEST_WHSEC })!;
const WS = 'cd8ca513-6c40-4041-808c-9f5d3d1a398b';
const PERIOD_START = 1791759343;
const PERIOD_END = 1794437743;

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

const scaleOnFile = (ws = WS) => ({
  id: 'sub_on_file',
  status: 'active',
  cancel_at_period_end: false,
  schedule: null,
  items: { data: [{ id: 'si_item', current_period_end: PERIOD_END, price: { id: 'price_cur', unit_amount: 19_900, recurring: { interval: 'month' } } }] },
  metadata: { workspace_id: ws, cvl_kind: 'plan', cvl_plan: 'scale', cvl_interval: 'month', cvl_visits: '50000' },
});

const scheduleFromSub = {
  id: 'sub_sched_1',
  phases: [{ start_date: PERIOD_START, end_date: PERIOD_END, items: [{ price: 'price_cur', quantity: 1 }] }],
};

describe('readSubscription — the fields a downgrade needs', () => {
  it('carries the price id, the period end, the cancel flag and the schedule', async () => {
    const cap = capture([{ match: /\/v1\/subscriptions\?/, body: { data: [{ ...scaleOnFile(), schedule: 'sub_sched_x', cancel_at_period_end: true }] } }]);
    const out = await getActiveSubscription(STRIPE, 'cus_x', cap.fetchImpl);
    expect(out.ok && out.subscription).toMatchObject({
      plan: 'scale', visits: 50_000, priceId: 'price_cur', periodEnd: new Date(PERIOD_END * 1000), cancelAtPeriodEnd: true, scheduleId: 'sub_sched_x',
    });
  });

  it('planChangeVerdict names a cheaper tier a downgrade', () => {
    const onFile = { id: 'sub', itemId: 'si', plan: 'scale' as const, interval: 'month' as const, visits: 50_000, priceId: 'p', periodEnd: null, cancelAtPeriodEnd: false, scheduleId: null };
    expect(planChangeVerdict(onFile, { plan: 'pro', interval: 'month', visits: null })).toBe('downgrade');
    expect(planChangeVerdict(onFile, { plan: 'free', interval: 'month', visits: null })).toBe('downgrade');
    expect(planChangeVerdict(onFile, { plan: 'scale', interval: 'month', visits: 25_000 })).toBe('downgrade');
    expect(planChangeVerdict(onFile, { plan: 'scale', interval: 'month', visits: 100_000 })).toBe('change');
  });
});

describe('the client: cancel at period end, schedule a cheaper tier, release', () => {
  it('setCancelAtPeriodEnd posts the flag and reads back the period end', async () => {
    const cap = capture([{ match: /\/v1\/subscriptions\/sub_on_file$/, body: { ...scaleOnFile(), cancel_at_period_end: true } }]);
    const out = await setCancelAtPeriodEnd(STRIPE, 'sub_on_file', true, cap.fetchImpl);
    expect(out).toEqual({ ok: true, cancelAtPeriodEnd: true, periodEnd: new Date(PERIOD_END * 1000) });
    expect(cap.calls[0]!.params.get('cancel_at_period_end')).toBe('true');
  });

  it('scheduleDowngrade: a schedule from the subscription, a product, then two phases — the current one to the period end, the new tier after it, prorated none, our metadata on both', async () => {
    const cap = capture([
      { match: /\/v1\/subscription_schedules$/, body: scheduleFromSub },
      { match: /\/v1\/products$/, body: { id: 'prod_new' } },
      { match: /\/v1\/subscription_schedules\/sub_sched_1$/, body: { ...scheduleFromSub, status: 'active' } },
    ]);
    const out = await scheduleDowngrade(STRIPE, { referralCode: null,
      subscriptionId: 'sub_on_file',
      current: { plan: 'scale', interval: 'month', visits: 50_000 },
      to: { plan: 'pro', interval: 'month', visits: null },
      workspaceId: WS,
      actorUserId: null,
    }, cap.fetchImpl);
    expect(out).toEqual({ ok: true, scheduleId: 'sub_sched_1' });
    expect(cap.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      'POST /v1/subscription_schedules', 'POST /v1/products', 'POST /v1/subscription_schedules/sub_sched_1',
    ]);
    expect(cap.calls[0]!.params.get('from_subscription')).toBe('sub_on_file');
    expect(cap.calls[1]!.params.get('name')).toBe('Convertlyft Pro');
    const p = cap.calls[2]!.params;
    expect(p.get('end_behavior')).toBe('release');
    expect(p.get('phases[0][start_date]')).toBe(String(PERIOD_START));
    expect(p.get('phases[0][end_date]')).toBe(String(PERIOD_END));
    expect(p.get('phases[0][items][0][price]')).toBe('price_cur');
    expect(p.get('phases[0][metadata][cvl_plan]')).toBe('scale');
    expect(p.get('phases[0][metadata][cvl_visits]')).toBe('50000');
    expect(p.get('phases[1][items][0][price_data][product]')).toBe('prod_new');
    expect(p.get('phases[1][items][0][price_data][unit_amount]')).toBe(String(PLANS.pro.priceUsdMonthly * 100));
    expect(p.get('phases[1][items][0][price_data][recurring][interval]')).toBe('month');
    // ONE period long, said the way the account's Stripe API version says it: `duration`
    // (interval + interval_count). `iterations` is unknown to it — the live test-mode run of
    // 2026-10-13 answered "400 Received unknown parameter: phases[iterations]".
    expect(p.get('phases[1][duration][interval]')).toBe('month');
    expect(p.get('phases[1][duration][interval_count]')).toBe('1');
    expect(p.get('phases[1][iterations]')).toBeNull();
    expect(p.get('phases[1][proration_behavior]')).toBe('none');
    expect(p.get('phases[1][metadata][workspace_id]')).toBe(WS);
    expect(p.get('phases[1][metadata][cvl_plan]')).toBe('pro');
    expect(p.get('phases[1][metadata][cvl_interval]')).toBe('month');
    expect(p.get('phases[1][metadata][cvl_visits]')).toBeNull();
  });

  it('a smaller Scale step carries its step and price', async () => {
    const cap = capture([
      { match: /\/v1\/subscription_schedules$/, body: scheduleFromSub },
      { match: /\/v1\/products$/, body: { id: 'prod_new' } },
      { match: /\/v1\/subscription_schedules\/sub_sched_1$/, body: scheduleFromSub },
    ]);
    await scheduleDowngrade(STRIPE, { referralCode: null,
      subscriptionId: 'sub_on_file',
      current: { plan: 'scale', interval: 'year', visits: 50_000 },
      to: { plan: 'scale', interval: 'year', visits: 25_000 },
      workspaceId: WS,
      actorUserId: 'cd8ca513-605a-4dc8-8bd0-66b28b86bdd9',
    }, cap.fetchImpl);
    const p = cap.calls[2]!.params;
    expect(p.get('phases[1][items][0][price_data][unit_amount]')).toBe(String(SCALE_STEPS[0]!.priceUsdYearly * 100));
    expect(p.get('phases[1][items][0][price_data][recurring][interval]')).toBe('year');
    expect(p.get('phases[1][metadata][cvl_visits]')).toBe('25000');
    expect(p.get('phases[1][metadata][cvl_actor]')).toBe('cd8ca513-605a-4dc8-8bd0-66b28b86bdd9');
  });

  it('releaseSchedule posts the release; a refusal carries Stripe’s sentence and never the key', async () => {
    const ok = capture([{ match: /\/v1\/subscription_schedules\/sub_sched_1\/release$/, body: { id: 'sub_sched_1', status: 'released' } }]);
    expect(await releaseSchedule(STRIPE, 'sub_sched_1', ok.fetchImpl)).toEqual({ ok: true });
    const no = capture([{ match: /\/release$/, status: 400, body: { error: { message: 'already released' } } }]);
    const out = await releaseSchedule(STRIPE, 'sub_sched_1', no.fetchImpl);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.detail).toMatch(/400 already released/);
  });
});

describe('POST /connect/billing/downgrade, /keep, and the payload', () => {
  let rdb: ConvertlyftDb;
  let driver: PgDriver;
  /** CVL-400 review 8: the schedule create gets no answer (it may have landed). */
  let createNoAnswer = false;
  let rws: string;
  let server: Server;
  let base: string;
  let owner: Principal;
  let member: Principal;
  let calls: Array<{ url: string; method: string; params: URLSearchParams }> = [];
  let onFile: unknown[] = [];

  const post = (path: string, body: unknown, headers: Record<string, string>) =>
    fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

  beforeAll(async () => {
    rdb = await ConvertlyftDb.openInMemory();
    driver = rdb.rawDriver() as unknown as PgDriver;
    rws = (await rdb.createWorkspace('theirs', 'https://a.example')).workspace_id;
    owner = await seedPrincipal(rdb, 'owner3@example.com');
    member = await seedPrincipal(rdb, 'member3@example.com');
    await grant(rdb, rws, owner, 'owner');
    await grant(rdb, rws, member, 'member');
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const params = new URLSearchParams(String(init?.body ?? ''));
      calls.push({ url: u, method: init?.method ?? 'GET', params });
      if (/\/v1\/subscriptions\?/.test(u)) return new Response(JSON.stringify({ data: onFile }), { status: 200 });
      if (/\/v1\/subscriptions\/sub_on_file$/.test(u) && createNoAnswer) return new Response(JSON.stringify({ error: { message: 'upstream timeout' } }), { status: 504 });
      if (/\/v1\/subscriptions\/sub_on_file$/.test(u)) {
        return new Response(JSON.stringify({ ...scaleOnFile(rws), cancel_at_period_end: params.get('cancel_at_period_end') === 'true' }), { status: 200 });
      }
      if (/\/v1\/subscription_schedules$/.test(u) && createNoAnswer) return new Response(JSON.stringify({ error: { message: 'upstream timeout' } }), { status: 504 });
      if (/\/v1\/subscription_schedules$/.test(u)) return new Response(JSON.stringify(scheduleFromSub), { status: 200 });
      if (/\/v1\/subscription_schedules\/sub_sched_1\/release$/.test(u)) return new Response(JSON.stringify({ id: 'sub_sched_1', status: 'released' }), { status: 200 });
      if (/\/v1\/subscription_schedules\/sub_sched_old\/release$/.test(u)) return new Response(JSON.stringify({ id: 'sub_sched_old', status: 'released' }), { status: 200 });
      if (/\/v1\/subscription_schedules\/sub_sched_1$/.test(u)) return new Response(JSON.stringify(scheduleFromSub), { status: 200 });
      if (/\/v1\/products$/.test(u)) return new Response(JSON.stringify({ id: 'prod_new' }), { status: 200 });
      return new Response('{}', { status: 500 });
    }) as unknown as typeof fetch;
    server = createConnectServer({
      env: { ...AUTHZ_ENV, CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: TEST_WHSEC },
      store: driver,
      fetchImpl,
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
    calls = [];
    onFile = [scaleOnFile(rws)];
    await driver.exec(
      `UPDATE billing_accounts SET stripe_customer_id = 'cus_onfile', plan = 'scale', plan_interval = 'month', plan_visits = 50000,
              plan_period_end = NULL, plan_cancel_at_period_end = false, pending_plan = NULL, pending_interval = NULL,
              pending_plan_visits = NULL, stripe_schedule_id = NULL, payment_failed_at = NULL
        WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [rws]);
    await driver.exec('DELETE FROM plan_change_requests');
  });

  const downgrade = (body: Record<string, unknown>, who = as(owner)) => post('/connect/billing/downgrade', { ws: rws, ...body }, who);
  const keep = (who = as(owner)) => post('/connect/billing/keep', { ws: rws }, who);
  const requests = () => driver.query<{ kind: string; to_plan: string | null; reasons: string[]; note: string | null }>('SELECT kind, to_plan, reasons, note FROM plan_change_requests ORDER BY id');

  it('is owner-only, and Stripe is never asked for a refused caller', async () => {
    expect((await downgrade({ plan: 'free' }, as(member))).status).toBe(403);
    expect((await downgrade({ plan: 'free' }, anonymous)).status).toBe(401);
    expect((await keep(as(member))).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it('refuses a body that names no tier we sell, or a tier that is not cheaper', async () => {
    expect((await downgrade({ plan: 'platinum' })).status).toBe(400);
    expect((await downgrade({ plan: 'pro', interval: 'weekly' })).status).toBe(400);
    const same = await downgrade({ plan: 'scale', interval: 'month', visits: 50_000 });
    expect(same.status).toBe(409);
    expect(await same.json()).toEqual({ error: 'not_a_downgrade' });
    expect(await (await downgrade({ plan: 'scale', visits: 100_000 })).json()).toEqual({ error: 'not_a_downgrade' });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('409 no_customer / no_subscription', async () => {
    onFile = [];
    expect(await (await downgrade({ plan: 'free' })).json()).toEqual({ error: 'no_subscription' });
    await driver.exec('UPDATE billing_accounts SET stripe_customer_id = NULL WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [rws]);
    expect(await (await downgrade({ plan: 'free' })).json()).toEqual({ error: 'no_customer' });
  });

  it('to Free: cancels at the period end on Stripe, notes the pending Free and the date, records the survey', async () => {
    const res = await downgrade({ plan: 'free', reasons: ['too_expensive', 'not_using'], note: 'Shop closed for the season.' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, pending: { plan: 'free', interval: null, visits: null, on: new Date(PERIOD_END * 1000).toISOString() } });
    const cancel = calls.find((c) => /\/v1\/subscriptions\/sub_on_file$/.test(c.url));
    expect(cancel?.params.get('cancel_at_period_end')).toBe('true');
    const state = await getSubscriptionState(driver, rws);
    expect(state).toMatchObject({ cancelAtPeriodEnd: true, pending: { plan: 'free', interval: null, visits: null }, scheduleId: null });
    expect(state.periodEnd).toBe(new Date(PERIOD_END * 1000).toISOString());
    expect(await requests()).toEqual([{ kind: 'cancel', to_plan: 'free', reasons: ['too_expensive', 'not_using'], note: 'Shop closed for the season.' }]);
    // The plan itself did not move: that is the webhook's, when Stripe ends it.
    const [row] = await driver.query<{ plan: string }>('SELECT plan FROM billing_accounts WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [rws]);
    expect(row!.plan).toBe('scale');
  });

  it('to a cheaper paid tier: schedules it on Stripe and notes the pending tier with its schedule', async () => {
    const res = await downgrade({ plan: 'pro', interval: 'month', reasons: ['fewer_visits'] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, pending: { plan: 'pro', interval: 'month', visits: null, on: new Date(PERIOD_END * 1000).toISOString() } });
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      'GET /v1/subscriptions', 'POST /v1/subscription_schedules', 'POST /v1/products', 'POST /v1/subscription_schedules/sub_sched_1',
    ]);
    const state = await getSubscriptionState(driver, rws);
    expect(state).toMatchObject({ cancelAtPeriodEnd: false, pending: { plan: 'pro', interval: 'month', visits: null }, scheduleId: 'sub_sched_1' });
    expect(await requests()).toEqual([{ kind: 'downgrade', to_plan: 'pro', reasons: ['fewer_visits'], note: null }]);
  });

  // CVL-400 row 11 (0447): a plan change in flight (or not yet reconciled) holds the schedule.
  it('409 change_in_flight while a plan change holds the account; a stale holder is settled and the downgrade runs', async () => {
    await driver.exec(`UPDATE billing_accounts SET plan_change_at = now(), plan_change_to = 'scale/year/25000' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [rws]);
    try {
      const res = await downgrade({ plan: 'pro' });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'change_in_flight' });
      // Review 5 ❓: a stale /change holder is settled, and — what is on file having moved — the owner re-chooses.
      await driver.exec(`UPDATE billing_accounts SET plan_change_at = now() - interval '1 hour', plan_change_to = 'scale/year/25000', stripe_subscription_id = NULL WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [rws]);
      const reconciled = await downgrade({ plan: 'pro' });
      expect(reconciled.status).toBe(409);
      expect(await reconciled.json()).toMatchObject({ error: 'previous_change_reconciled' });
      // Review 3 🔴1: a STALE holder never blocks for good — it is settled, then the downgrade runs.
      await driver.exec(`UPDATE billing_accounts SET plan_change_at = now() - interval '1 hour', plan_change_to = 'downgrade' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [rws]);
      expect((await downgrade({ plan: 'pro' })).status).toBe(200);
      const [m] = await driver.query<{ at: string | null }>('SELECT plan_change_at::text AS at FROM billing_accounts WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [rws]);
      expect(m!.at).toBeNull();
    } finally {
      await driver.exec(`UPDATE billing_accounts SET plan_change_at = NULL, plan_change_to = NULL WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [rws]);
    }
  });

  // CVL-400 review 8: a downgrade whose schedule create gets no answer is HELD, not "failed".
  it('a downgrade with no answer from Stripe is held: change_unconfirmed, marker kept', async () => {
    createNoAnswer = true;
    try {
      const res = await downgrade({ plan: 'pro' });
      expect(res.status).toBe(502);
      expect(await res.json()).toMatchObject({ error: 'change_unconfirmed' });
      const [m] = await driver.query<{ at: string | null; since: string | null }>('SELECT plan_change_at::text AS at, plan_change_held_since::text AS since FROM billing_accounts WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [rws]);
      expect(m!.at).not.toBeNull();
      expect(m!.since).not.toBeNull();
    } finally {
      createNoAnswer = false;
      await driver.exec(`UPDATE billing_accounts SET plan_change_at = NULL, plan_change_to = NULL, plan_change_held_since = NULL WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [rws]);
    }
  });

  it('a downgrade to Free whose cancel flag gets no answer is held too', async () => {
    createNoAnswer = true;
    try {
      const res = await downgrade({ plan: 'free' });
      expect(res.status).toBe(502);
      expect(await res.json()).toMatchObject({ error: 'change_unconfirmed' });
    } finally {
      createNoAnswer = false;
      await driver.exec(`UPDATE billing_accounts SET plan_change_at = NULL, plan_change_to = NULL, plan_change_held_since = NULL WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [rws]);
    }
  });

  it('refuses a second change while one is pending, and refuses a survey it cannot store', async () => {
    await downgrade({ plan: 'pro' });
    const again = await downgrade({ plan: 'free' });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'change_pending' });
    expect((await downgrade({ plan: 'free', reasons: 'yes' })).status).toBe(400);
    expect((await downgrade({ plan: 'free', note: 'x'.repeat(501) })).status).toBe(400);
  });

  it('keep: releases the schedule, un-cancels, clears the note, records "keep"; nothing pending is a 409', async () => {
    expect(await (await keep()).json()).toEqual({ error: 'nothing_pending' });
    await downgrade({ plan: 'pro' });
    calls = [];
    const res = await keep();
    expect(res.status).toBe(200);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual(['POST /v1/subscription_schedules/sub_sched_1/release']);
    expect(await getSubscriptionState(driver, rws)).toMatchObject({ pending: null, scheduleId: null, cancelAtPeriodEnd: false });
    expect((await requests()).map((r) => r.kind)).toEqual(['downgrade', 'keep']);
    await downgrade({ plan: 'free' });
    calls = [];
    await keep();
    const uncancel = calls.find((c) => /\/v1\/subscriptions\/sub_on_file$/.test(c.url));
    expect(uncancel?.params.get('cancel_at_period_end')).toBe('false');
    expect(await getSubscriptionState(driver, rws)).toMatchObject({ pending: null, cancelAtPeriodEnd: false });
  });

  it('keep un-cancels the subscription ON FILE by id when the active lookup finds nothing, and refuses when nothing is on file', async () => {
    await downgrade({ plan: 'free' });
    onFile = []; // past due, or a tier not sold: not 'active' to the lookup
    await driver.exec(`UPDATE billing_accounts SET stripe_subscription_id = 'sub_on_file' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [rws]);
    calls = [];
    expect((await keep()).status).toBe(200);
    const uncancel = calls.find((c) => /\/v1\/subscriptions\/sub_on_file$/.test(c.url));
    expect(uncancel?.params.get('cancel_at_period_end')).toBe('false');
    expect(await getSubscriptionState(driver, rws)).toMatchObject({ pending: null, cancelAtPeriodEnd: false });

    await driver.exec(`UPDATE billing_accounts SET stripe_subscription_id = NULL, plan_cancel_at_period_end = true, pending_plan = 'free' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [rws]);
    const res = await keep();
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'keep_failed' });
    // Nothing was cleared: the note still says what Stripe still holds.
    expect(await getSubscriptionState(driver, rws)).toMatchObject({ pending: { plan: 'free' }, cancelAtPeriodEnd: true });
  });

  it('a schedule still attached on Stripe (its note spent) is released before a new downgrade is scheduled', async () => {
    onFile = [{ ...scaleOnFile(rws), schedule: 'sub_sched_old' }];
    const res = await downgrade({ plan: 'pro' });
    expect(res.status).toBe(200);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      'GET /v1/subscriptions', 'POST /v1/subscription_schedules/sub_sched_old/release', 'POST /v1/subscription_schedules', 'POST /v1/products', 'POST /v1/subscription_schedules/sub_sched_1',
    ]);
  });

  it('the payload says when the plan renews or ends, what is pending, and the failed-payment grace', async () => {
    const read = async () => (await (await fetch(`${base}/connect/billing?ws=${rws}`, { headers: as(owner) })).json()) as {
      plan: { renews_on: string | null; ends_on: string | null; pending: { plan: string; name: string; visits: number | null; interval: string | null; on: string | null } | null };
      payment: { failed_at: string | null; grace_until: string | null; grace_days: number };
    };
    let body = await read();
    expect(body.plan).toMatchObject({ renews_on: null, ends_on: null, pending: null });
    expect(body.payment).toMatchObject({ failed_at: null, grace_until: null, grace_days: PAYMENT_GRACE_DAYS });

    await recordSubscriptionPeriod(driver, rws, { periodEnd: new Date('2026-11-11T12:00:00Z'), cancelAtPeriodEnd: false });
    body = await read();
    expect(body.plan.renews_on).toBe('2026-11-11T12:00:00.000Z');
    expect(body.plan.ends_on).toBeNull();

    await setPendingChange(driver, rws, { plan: 'pro', interval: 'month', visits: null }, 'sub_sched_1');
    body = await read();
    expect(body.plan.pending).toEqual({ plan: 'pro', name: 'Pro', visits: null, interval: 'month', on: '2026-11-11T12:00:00.000Z' });

    await recordSubscriptionPeriod(driver, rws, { periodEnd: new Date('2026-11-11T12:00:00Z'), cancelAtPeriodEnd: true });
    body = await read();
    expect(body.plan.renews_on).toBeNull();
    expect(body.plan.ends_on).toBe('2026-11-11T12:00:00.000Z');

    await markPaymentFailed(driver, rws, new Date('2026-10-20T08:00:00Z'));
    body = await read();
    expect(body.payment.failed_at).toBe('2026-10-20T08:00:00.000Z');
    expect(body.payment.grace_until).toBe(new Date(Date.UTC(2026, 9, 20 + PAYMENT_GRACE_DAYS, 8)).toISOString());
  });
});

describe('review 2026-10-12 — keep by the subscription on file, the schedule carries what the phase had, one period, a stale schedule is released', () => {
  it('scheduleDowngrade carries phase 0’s coupon, tax rates and trial, and gives phase 1 one period', async () => {
    const withExtras = {
      ...scheduleFromSub,
      phases: [{ ...scheduleFromSub.phases[0], discounts: [{ coupon: 'cvl_promo_1', promotion_code: null }], default_tax_rates: [{ id: 'txr_1' }], trial_end: PERIOD_END - 86_400 }],
    };
    const cap = capture([
      { match: /\/v1\/subscription_schedules$/, body: withExtras },
      { match: /\/v1\/products$/, body: { id: 'prod_new' } },
      { match: /\/v1\/subscription_schedules\/sub_sched_1$/, body: withExtras },
    ]);
    const out = await scheduleDowngrade(STRIPE, { referralCode: null,
      subscriptionId: 'sub_on_file',
      current: { plan: 'scale', interval: 'month', visits: 50_000 },
      to: { plan: 'pro', interval: 'month', visits: null },
      workspaceId: WS,
      actorUserId: null,
    }, cap.fetchImpl);
    expect(out).toEqual({ ok: true, scheduleId: 'sub_sched_1' });
    const p = cap.calls[2]!.params;
    expect(p.get('phases[0][discounts][0][coupon]')).toBe('cvl_promo_1');
    expect(p.get('phases[0][default_tax_rates][0]')).toBe('txr_1');
    expect(p.get('phases[0][trial_end]')).toBe(String(PERIOD_END - 86_400));
    expect(p.get('phases[1][duration][interval]')).toBe('month');
    expect(p.get('phases[1][duration][interval_count]')).toBe('1');
  });

  // CVL-400 review: no answer on the create may still have made a schedule. It is found on the
  // subscription and released, so it cannot refuse every later change.
  it('an unanswered schedule create: the subscription is read and an orphan schedule released', async () => {
    const cap = capture([
      { match: /\/v1\/subscription_schedules$/, status: 504, body: { error: { message: 'timeout' } } },
      { match: /\/v1\/subscriptions\/sub_on_file$/, body: { id: 'sub_on_file', schedule: 'sub_sched_orphan' } },
      { match: /\/v1\/subscription_schedules\/sub_sched_orphan\/release$/, body: { id: 'sub_sched_orphan' } },
    ]);
    const out = await scheduleDowngrade(STRIPE, { referralCode: null,
      subscriptionId: 'sub_on_file',
      current: { plan: 'scale', interval: 'month', visits: 50_000 },
      to: { plan: 'pro', interval: 'month', visits: null },
      workspaceId: WS,
      actorUserId: null,
    }, cap.fetchImpl);
    expect(out.ok).toBe(false);
    expect(cap.calls.map((c) => `${c.method} ${c.url.replace(/^https:\/\/api\.stripe\.com/, '')}`)).toEqual([
      'POST /v1/subscription_schedules', 'GET /v1/subscriptions/sub_on_file', 'POST /v1/subscription_schedules/sub_sched_orphan/release',
    ]);
  });
});
