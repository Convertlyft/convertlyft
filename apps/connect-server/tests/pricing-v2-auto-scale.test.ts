import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { createAuthUser } from '../../../packages/db/src/members';
import { attachBillingAccount, setWorkspacePlan } from '../../../packages/db/src/workspace-plan';
import { setAutoScaleCap } from '../../../packages/db/src/auto-scale';
import { stripeEnv } from '../lib/stripe-env.ts';
import { runAutoScale } from '../lib/billing-auto-scale.ts';

/**
 * Pricing v2 V5 (build plan acceptance): an over-limit account with auto-scale on and a $49 limit moves
 * 25k → 50k after the email, never above the limit, never down, never while the owner has a change pending.
 */
const OWNER = '88888888-8888-4888-8888-888888888888';
const NOW = new Date('2026-10-20T10:00:00Z');
const STRIPE = stripeEnv({ CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: 'whsec_localonly_0000000000000000' })!;
let db: ConvertlyftDb;
let d: PgDriver;
let ws: string;
let calls: Array<{ path: string; params: URLSearchParams }>;

const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = new URL(String(url));
  calls.push({ path: `${init?.method ?? 'GET'} ${u.pathname}`, params: new URLSearchParams(String(init?.body ?? '')) });
  if (u.pathname === '/v1/subscriptions' && (init?.method ?? 'GET') === 'GET') {
    return new Response(JSON.stringify({ data: [{ id: 'sub_1', items: { data: [{ id: 'si_1' }] }, metadata: { cvl_plan: 'pro', cvl_interval: 'month', cvl_visits: '25000' } }] }), { status: 200 });
  }
  if (u.pathname === '/v1/products') return new Response(JSON.stringify({ id: 'prod_1' }), { status: 200 });
  if (u.pathname === '/v1/subscriptions/sub_1') return new Response(JSON.stringify({ id: 'sub_1' }), { status: 200 });
  return new Response('{"error":{"message":"unexpected"}}', { status: 500 });
}) as typeof fetch;

const run = () => runAutoScale(d as never, STRIPE, { now: NOW, fetchImpl, inBudget: () => true, log: () => {} });
async function emailed(hoursAgo: number, target = 50_000) {
  await d.exec(`insert into lifecycle_email_log (workspace_id, user_id, kind, key, claimed_at, outcome)
                values ($1, $2, 'auto_scale_soon', $3, $4, 'sent')`, [ws, OWNER, `2026-10:${target}`, new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString()]);
}

const was = process.env.CVL_PRICING_V2;
beforeEach(async () => {
  process.env.CVL_PRICING_V2 = '1'; // the sweep only runs auto-scale with the switch on
  calls = [];
  db = await ConvertlyftDb.openInMemory();
  d = db.rawDriver();
  await createAuthUser(d, OWNER, 'owner@autoscale.example', null);
  ws = (await db.createWorkspace('autoscale.example', 'https://autoscale.example')).workspace_id;
  await attachBillingAccount(d, ws, OWNER);
  await setWorkspacePlan(d, ws, 'pro', 'month', 25_000);
  await d.exec(`update billing_accounts set stripe_customer_id = 'cus_1' where id = (select billing_account_id from workspaces where id = $1)`, [ws]);
  await setAutoScaleCap(d, ws, 49);
  await d.exec(`insert into account_usage_month (account_id, month, visits) select billing_account_id, '2026-10-01', 31000 from workspaces where id = $1`, [ws]);
});
afterEach(async () => {
  await db.close();
  if (was === undefined) delete process.env.CVL_PRICING_V2;
  else process.env.CVL_PRICING_V2 = was;
});

describe('auto-scale', () => {
  it('waits for the email; a day after it, moves 25k → 50k on Stripe ($49) and stamps the move', async () => {
    expect(await run()).toMatchObject({ moved: 0, waiting_email: 1 });
    await emailed(2);
    expect(await run()).toMatchObject({ moved: 0, waiting_email: 1 });
    await d.exec(`delete from lifecycle_email_log`);
    await emailed(25);
    expect(await run()).toMatchObject({ moved: 1 });
    const update = calls.find((c) => c.path === 'POST /v1/subscriptions/sub_1')!;
    expect(update.params.get('metadata[cvl_visits]')).toBe('50000');
    expect(update.params.get('items[0][price_data][unit_amount]')).toBe('4900');
    expect(update.params.get('items[0][price_data][recurring][interval]')).toBe('month');
    const [a] = await d.query<{ from: number; at: string | null }>(`select auto_scaled_from as from, auto_scaled_at::text as at from billing_accounts`);
    expect(a).toMatchObject({ from: 25_000 });
    expect(a!.at).not.toBeNull();
  });
  it('CVL-589: the move carries the affiliate kept on the account', async () => {
    await d.exec(`update billing_accounts set affiliate_code = 'jane-doe'`);
    await emailed(25);
    expect(await run()).toMatchObject({ moved: 1 });
    expect(calls.find((c) => c.path === 'POST /v1/subscriptions/sub_1')!.params.get('metadata[referral_code]')).toBe('jane-doe');
  });
  it('never while the owner has a change pending; nothing when the visits fit', async () => {
    await emailed(25);
    await d.exec(`update billing_accounts set pending_plan = 'pro', pending_plan_visits = 10000`);
    expect(await run()).toMatchObject({ moved: 0, pending: 1 });
    await d.exec(`update billing_accounts set pending_plan = null, pending_plan_visits = null`);
    await d.exec(`update account_usage_month set visits = 20000`);
    expect(await run()).toMatchObject({ moved: 0, waiting_email: 0 });
    expect(calls).toEqual([]);
  });
});
