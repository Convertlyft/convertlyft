import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { PLANS } from '../../../packages/db/src/plans.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * THE PORTAL ROUTE, THE YEARLY PRICE ON THE WIRE, AND THE REFILL DOOR.
 *
 * `POST /connect/billing/portal` opens Stripe's billing page for the customer
 * on file. OWNER-only like every billing write; 503 when this deployment
 * cannot take payment (same fact `payment.connected` renders); 409 when no
 * Checkout has ever completed for the workspace, because there is no customer
 * to open a page for — and the payload says that in advance as
 * `payment.customer_on_file`, so the room never shows a door onto a 409.
 *
 * `GET /connect/billing/refill` is the cron's door: a bearer secret, not a
 * session. Without the secret it is 401 and grants nothing.
 */

const STRIPE_ENV = {
  ...AUTHZ_ENV,
  CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000',
  CVL_STRIPE_WEBHOOK_SECRET: 'whsec_localonly_0000000000000000',
  CRON_SECRET: 'cron-test-secret',
};

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
let portalCalls: URLSearchParams[] = [];

const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith('/billing_portal/sessions')) {
      portalCalls.push(new URLSearchParams(String(init?.body ?? '')));
      return new Response(JSON.stringify({ id: 'bps_1', url: 'https://billing.stripe.com/p/session/x' }), { status: 200 });
    }
    return new Response('{}', { status: 500 });
  }) as unknown as typeof fetch;
  // Tier figures are sent only once paid plans open (admin A4, R5 B).
  server = createConnectServer({ env: STRIPE_ENV, store: driver, fetchImpl, paidPlansOpen: true });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});
beforeEach(async () => {
  portalCalls = [];
  await driver.exec('UPDATE billing_accounts SET stripe_customer_id = NULL, plan = NULL WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [ws]);
  await driver.exec('DELETE FROM credit_ledger WHERE billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [ws]).catch(() => undefined);
});

describe('POST /connect/billing/portal', () => {
  it('refuses a MEMBER with 403 and an anonymous caller with 401', async () => {
    expect((await post('/connect/billing/portal', { ws }, as(member))).status).toBe(403);
    expect((await post('/connect/billing/portal', { ws }, anonymous)).status).toBe(401);
    expect(portalCalls).toHaveLength(0);
  });
  it('answers 409 to the OWNER when no Checkout has ever completed — there is no customer to open', async () => {
    const res = await post('/connect/billing/portal', { ws }, as(owner));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'no_customer' });
    expect(portalCalls).toHaveLength(0);
  });
  it('opens Stripe’s page for the customer on file, returning to the room', async () => {
    await driver.exec('UPDATE billing_accounts SET stripe_customer_id = $1 WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $2)', ['cus_onfile', ws]);
    const res = await post('/connect/billing/portal', { ws }, as(owner));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, url: 'https://billing.stripe.com/p/session/x' });
    expect(portalCalls).toHaveLength(1);
    expect(portalCalls[0]?.get('customer')).toBe('cus_onfile');
    expect(portalCalls[0]?.get('return_url')).toMatch(new RegExp(`/app/#/billing\\?ws=${ws}$`));
  });
});

describe('GET /connect/billing carries the yearly price and whether a customer is on file', () => {
  it('payment says connected and customer_on_file, both honestly', async () => {
    const before = (await (await get(`/connect/billing?ws=${ws}`, as(owner))).json()) as {
      payment: unknown;
      tiers: Array<{ key: string; price: { amount: number }; price_yearly: { amount: number } }>;
    };
    expect(before.payment).toEqual({ connected: true, customer_on_file: false, failed_at: null, grace_until: null, grace_days: 7 });
    for (const tier of before.tiers) {
      expect(tier.price_yearly.amount, tier.key).toBe(tier.price.amount * 10);
    }
    // 0268: the lineup sold is Free / Pro / Scale; a legacy tier is listed only when it is on file.
    expect(before.tiers.find((t) => t.key === 'pro')?.price_yearly).toEqual({
      amount: PLANS.pro.priceUsdYearly,
      currency: 'USD',
    });
    await driver.exec('UPDATE billing_accounts SET stripe_customer_id = $1 WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $2)', ['cus_onfile', ws]);
    const after = (await (await get(`/connect/billing?ws=${ws}`, as(owner))).json()) as { payment: unknown };
    expect(after.payment).toEqual({ connected: true, customer_on_file: true, failed_at: null, grace_until: null, grace_days: 7 });
  });
});

describe('GET /connect/billing/refill — the cron’s door', () => {
  it('refuses without the bearer secret and grants nothing', async () => {
    await driver.exec(`UPDATE billing_accounts SET plan = 'growth' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [ws]);
    expect((await get('/connect/billing/refill', {})).status).toBe(401);
    expect((await get('/connect/billing/refill', { authorization: 'Bearer wrong' })).status).toBe(401);
    const rows = await driver.query<{ n: string }>('SELECT count(*)::text AS n FROM credit_ledger WHERE billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [ws]);
    expect(rows[0]?.n).toBe('0');
  });
  it('grants the period to every workspace with a plan on file, and reports the count', async () => {
    await driver.exec(`UPDATE billing_accounts SET plan = 'growth' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`, [ws]);
    const res = await get('/connect/billing/refill', { authorization: 'Bearer cron-test-secret' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; granted: number; skipped: number };
    expect(body.ok).toBe(true);
    expect(body.granted).toBeGreaterThanOrEqual(1);
    const again = (await (await get('/connect/billing/refill', { authorization: 'Bearer cron-test-secret' })).json()) as { granted: number };
    expect(again.granted).toBe(0);
  });
  it('A8: every pass writes one billing-refill job_runs marker; a refused call writes none', async () => {
    const count = async () =>
      Number((await driver.query<{ n: string }>(`SELECT count(*)::text AS n FROM job_runs WHERE job = 'billing-refill'`))[0]?.n);
    const before = await count();
    await get('/connect/billing/refill', { authorization: 'Bearer wrong' });
    expect(await count()).toBe(before);
    await get('/connect/billing/refill', { authorization: 'Bearer cron-test-secret' });
    expect(await count()).toBe(before + 1);
    const [row] = await driver.query<{ outcome: string; counts: Record<string, unknown> }>(
      `SELECT outcome, counts FROM job_runs WHERE job = 'billing-refill' ORDER BY ran_at DESC, id DESC LIMIT 1`);
    expect(row?.outcome).toBe('ok');
    expect(row?.counts).toMatchObject({ granted: expect.any(Number), skipped: expect.any(Number), failed: 0 });
  });
});
