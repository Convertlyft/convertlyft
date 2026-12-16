import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { TOPUP_CREDITS_PER_PACK, TOPUP_USD_PER_PACK } from '../../../packages/db/src/plans.ts';
import { PAYMENT_GRACE_DAYS } from '../../../packages/db/src/billing-policy.ts';
import { grantMonthlyCredits, spendCredits } from '../../../packages/db/src/credit-ledger.ts';
import { billingPeriod } from '../../../packages/db/src/plans.ts';
import { getSubscriptionState, markPaymentFailed, setStripeCustomer, setWorkspacePlan } from '../../../packages/db/src/workspace-plan.ts';
import { stripeEnv } from '../lib/stripe-env.ts';
import { JOB, runBillingSweep } from '../lib/billing-sweep.ts';
import { AUTHZ_ENV } from './authz-fixtures.ts';

/**
 * THE BILLING SWEEP (pricing spec §5.4 and §5.7) — the two things that move
 * money or end a plan without a press, run every five minutes from a Vercel
 * cron through `GET /connect/billing/sweep`:
 *
 *   dunning   a failed payment older than the grace (7 days) ends the
 *             subscription on Stripe (after reading that it is still live);
 *             the webhook's `customer.subscription.deleted` then returns the
 *             account to Free and clears the clock — the sweep never clears it.
 *   auto top-up   an account with a ceiling and no credits left buys ONE pack
 *             off-session on the card Stripe holds, never past the ceiling in
 *             a month; the credits, the `payments` receipt and a marker keyed
 *             by the PaymentIntent id post in one transaction, so a re-run
 *             cannot post them twice; the Idempotency-Key counts the automatic
 *             packs already posted this month, so a pack bought by hand in
 *             between does not turn a retry into a second charge.
 *
 * INERT while paid plans are closed: counted, and Stripe is never called.
 * Every Stripe call is captured, never sent. Shapes probed 2026-10-12.
 */

const STRIPE = stripeEnv({ CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: 'whsec_localonly_0000000000000000' })!;
const NOW = new Date('2026-10-20T12:00:00Z');
const PERIOD = billingPeriod(NOW, 'UTC');

let db: ConvertlyftDb;
let store: PgDriver;
let ws: string;
let calls: Array<{ url: string; method: string; params: URLSearchParams; headers: Headers }> = [];
let defaultPm: string | null = 'pm_saved';
let listedPms: string[] = [];
let intentStatus = 'succeeded';
let intentHttp = 200;
let subStatus = 'past_due';
let piSeq = 0;

const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url);
  const params = new URLSearchParams(String(init?.body ?? ''));
  calls.push({ url: u, method: init?.method ?? 'GET', params, headers: new Headers((init?.headers ?? {}) as Record<string, string>) });
  if (/\/v1\/subscriptions\/sub_/.test(u) && init?.method === 'DELETE') return new Response(JSON.stringify({ id: 'sub_x', status: 'canceled' }), { status: 200 });
  if (/\/v1\/subscriptions\/sub_/.test(u)) return new Response(JSON.stringify({ id: 'sub_x', status: subStatus }), { status: 200 });
  if (/\/v1\/customers\/cus_/.test(u)) return new Response(JSON.stringify({ id: 'cus_x', invoice_settings: { default_payment_method: defaultPm } }), { status: 200 });
  if (/\/v1\/payment_methods\?/.test(u)) return new Response(JSON.stringify({ data: listedPms.map((id) => ({ id })) }), { status: 200 });
  if (/\/v1\/payment_intents$/.test(u)) {
    if (intentHttp !== 200) return new Response(JSON.stringify({ error: { message: 'Your card was declined.' } }), { status: intentHttp });
    piSeq += 1;
    return new Response(JSON.stringify({ id: `pi_${params.get('customer')}_${piSeq}`, status: intentStatus, livemode: false, amount_received: intentStatus === 'succeeded' ? 1000 : 0 }), { status: 200 });
  }
  return new Response('{"error":{"message":"unexpected"}}', { status: 500 });
}) as unknown as typeof fetch;

async function balance(): Promise<number> {
  const rows = await store.query<{ total: string }>(
    'SELECT coalesce(sum(amount), 0)::text AS total FROM credit_ledger WHERE billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [ws]);
  return Number(rows[0]?.total ?? 0);
}
async function topups(): Promise<Array<{ action: string; amount: string }>> {
  return store.query(`SELECT action, amount::text AS amount FROM credit_ledger WHERE entry_type = 'topup' AND billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1) ORDER BY id`, [ws]);
}
async function markers(): Promise<Array<{ event_id: string; event_type: string; applied: string; credits: string }>> {
  return store.query('SELECT event_id, event_type, applied, credits::text AS credits FROM stripe_events WHERE workspace_id = $1 ORDER BY received_at, event_id', [ws]);
}
async function receipts(): Promise<Array<{ kind: string; total_cents: string; stripe_payment_intent: string; credits: string }>> {
  return store.query('SELECT kind, total_cents::text AS total_cents, stripe_payment_intent, credits::text AS credits FROM payments WHERE workspace_id = $1 ORDER BY paid_at', [ws]);
}
async function spent(): Promise<void> {
  await setWorkspacePlan(store, ws, 'pro', 'month');
  await grantMonthlyCredits(store, ws, PERIOD);
  await spendCredits(store, { workspaceId: ws, action: 'site-audit', credits: 12_000, period: PERIOD });
}
const paths = () => calls.map((c) => `${c.method} ${new URL(c.url).pathname}`);
const sweep = (opts: { stripe?: typeof STRIPE | null; paidPlansOpen?: boolean } = {}) =>
  runBillingSweep({ store, stripe: opts.stripe === undefined ? STRIPE : opts.stripe, fetchImpl, now: NOW, paidPlansOpen: opts.paidPlansOpen ?? true });

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  store = db.rawDriver() as unknown as PgDriver;
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  calls = [];
  defaultPm = 'pm_saved';
  listedPms = [];
  intentStatus = 'succeeded';
  intentHttp = 200;
  subStatus = 'past_due';
  await store.exec('DELETE FROM workspaces');
  ws = (await db.createWorkspace('sweep shop', 'https://sweep.example')).workspace_id;
});

describe('while paid plans are closed', () => {
  it('counts what it would do and calls Stripe for nothing — no charge, no cancellation', async () => {
    await spent();
    await setStripeCustomer(store, ws, 'cus_x');
    await store.exec(`UPDATE billing_accounts SET stripe_subscription_id = 'sub_due', payment_failed_at = $2 WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`,
      [ws, new Date(NOW.getTime() - 10 * 86_400_000).toISOString()]);
    const out = await sweep({ paidPlansOpen: false });
    expect(out.inert).toBe(true);
    expect(out.dunning).toEqual({ due: 1, cancelled: 0, already_ended: 0, failed: 0 });
    expect(calls).toHaveLength(0);
    expect(await balance()).toBe(0);
  });
});

describe('dunning (spec §5.7)', () => {
  it('a failure older than the grace ends a live subscription on Stripe and leaves the clock to the deletion event; a younger one waits', async () => {
    await setWorkspacePlan(store, ws, 'pro', 'month');
    await store.exec(`UPDATE billing_accounts SET stripe_subscription_id = 'sub_due' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [ws]);
    const failedAt = new Date(NOW.getTime() - (PAYMENT_GRACE_DAYS * 86_400_000 - 3_600_000));
    await markPaymentFailed(store, ws, failedAt);
    let out = await sweep();
    expect(out.dunning).toEqual({ due: 0, cancelled: 0, already_ended: 0, failed: 0 });
    expect(calls).toHaveLength(0);

    const due = new Date(NOW.getTime() - (PAYMENT_GRACE_DAYS * 86_400_000 + 60_000));
    await store.exec('UPDATE billing_accounts SET payment_failed_at = $2 WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [ws, due.toISOString()]);
    out = await sweep();
    expect(out.dunning).toEqual({ due: 1, cancelled: 1, already_ended: 0, failed: 0 });
    expect(paths()).toEqual(['GET /v1/subscriptions/sub_due', 'DELETE /v1/subscriptions/sub_due']);
    // The clock stays until Stripe's deletion event clears it; the plan is the webhook's to move.
    expect((await getSubscriptionState(store, ws)).paymentFailedAt).toBe(due.toISOString());
    const [row] = await store.query<{ plan: string }>('SELECT plan FROM billing_accounts WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [ws]);
    expect(row!.plan).toBe('pro');

    // The next pass finds Stripe has ended it already: counted, not ended twice.
    calls = [];
    subStatus = 'canceled';
    out = await sweep();
    expect(out.dunning).toEqual({ due: 1, cancelled: 0, already_ended: 1, failed: 0 });
    expect(paths()).toEqual(['GET /v1/subscriptions/sub_due']);
  });

  it('without Stripe configured the due account is counted and nothing is called', async () => {
    await store.exec(`UPDATE billing_accounts SET stripe_subscription_id = 'sub_due', payment_failed_at = $2 WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`,
      [ws, new Date(NOW.getTime() - 10 * 86_400_000).toISOString()]);
    const out = await sweep({ stripe: null });
    expect(out.dunning).toEqual({ due: 1, cancelled: 0, already_ended: 0, failed: 0 });
    expect(calls).toHaveLength(0);
  });
});

// CVL-400 row 28: a test key in production switches payments off; subscriptions due to end are then
// not ended, and the job says so (job_failing) instead of recording an ok run.
describe('the sweep while production holds a test key', () => {
  it('records a failed run when accounts are due and payments are off', async () => {
    const off = createConnectServer({
      env: { ...AUTHZ_ENV, VERCEL_ENV: 'production', CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CRON_SECRET: 'cron-secret' },
      store, fetchImpl, paidPlansOpen: true,
    });
    await new Promise<void>((resolve) => off.listen(0, '127.0.0.1', resolve));
    try {
      await store.exec(`UPDATE billing_accounts SET stripe_subscription_id = 'sub_due', payment_failed_at = $2 WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`,
        [ws, new Date(Date.now() - 10 * 86_400_000).toISOString()]);
      const res = await fetch(`http://127.0.0.1:${(off.address() as AddressInfo).port}/connect/billing/sweep`, { headers: { authorization: 'Bearer cron-secret' } });
      expect(((await res.json()) as { dunning: { due: number } }).dunning.due).toBe(1);
      const [run] = await store.query<{ outcome: string }>('SELECT outcome FROM job_runs WHERE job = $1 ORDER BY ran_at DESC LIMIT 1', [JOB]);
      expect(run!.outcome).toBe('failed');
    } finally {
      await new Promise((resolve) => off.close(resolve));
    }
  });
});

// CVL-400 row 11 (0447): a plan-change marker whose answer never came is settled by the sweep too,
// so it never holds an account until the owner's next change.
describe('the sweep settles stale plan-change markers', () => {
  it('a stale non-tier marker is cleared and counted', async () => {
    await store.exec(`UPDATE billing_accounts SET plan_change_at = now() - interval '1 hour', plan_change_to = 'downgrade' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [ws]);
    const out = await runBillingSweep({ store, stripe: STRIPE, fetchImpl, paidPlansOpen: true, now: new Date() });
    expect(out.markers).toEqual({ settled: 1, unsettled: 0 });
    const [m] = await store.query<{ at: string | null }>('SELECT plan_change_at::text AS at FROM billing_accounts WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [ws]);
    expect(m!.at).toBeNull();
  });
});

describe('auto top-up was removed (CVL-388 S30, owner 2026-10-20)', () => {
  it('credits gone, a saved card and a ceiling left in the old column: the sweep buys nothing and asks Stripe for no charge', async () => {
    await spent();
    await setStripeCustomer(store, ws, 'cus_x');
    // The column outlives the code until its drop migration; a value left in it must change nothing.
    await store.exec(`UPDATE billing_accounts SET credit_topup_monthly_cap_usd = 20 WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [ws]);
    const out = await sweep();
    expect(out).not.toHaveProperty('topups');
    expect(paths().filter((p) => p.includes('payment_intents') || p.includes('payment_methods'))).toEqual([]);
    expect(await topups()).toEqual([]);
    expect(await markers()).toEqual([]);
    expect(await receipts()).toEqual([]);
  });
});

describe('GET /connect/billing/sweep — the cron’s door', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    server = createConnectServer({
      env: { ...AUTHZ_ENV, CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: 'whsec_localonly_0000000000000000', CRON_SECRET: 'cron-secret' },
      store, fetchImpl, paidPlansOpen: true,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('401 without the bearer secret; with it, runs and records the job', async () => {
    expect((await fetch(`${base}/connect/billing/sweep`)).status).toBe(401);
    const res = await fetch(`${base}/connect/billing/sweep`, { headers: { authorization: 'Bearer cron-secret' } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; inert: boolean; dunning: unknown };
    expect(body.ok).toBe(true);
    expect(body.inert).toBe(false);
    expect(body.dunning).toEqual({ due: 0, cancelled: 0, already_ended: 0, failed: 0 });
    const [run] = await store.query<{ job: string; outcome: string }>('SELECT job, outcome FROM job_runs WHERE job = $1 ORDER BY ran_at DESC LIMIT 1', [JOB]);
    expect(run).toEqual({ job: 'billing-sweep', outcome: 'ok' });
  });
});
