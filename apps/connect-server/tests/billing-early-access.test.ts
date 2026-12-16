import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { PAID_PLANS_OPEN } from '../lib/early-access.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * EARLY ACCESS (MVP launch D7, 2026-09-20) — everything is free for now, so
 * nothing may be bought: the payload offers no tier and the two routes that
 * start a charge refuse in words, without asking Stripe for anything.
 *
 * ONE SWITCH governs all of it — `PAID_PLANS_OPEN` in `lib/early-access.ts` —
 * and both of its positions are run here against the same server code. Stripe
 * is CONFIGURED in both, so what is asserted is the switch and not the 503 a
 * deployment without keys answers anyway.
 *
 * PAID LAUNCH (2026-10-14): the switch ships OPEN. The default server (no
 * injected flag) is the open one; the closed position is still run, injected,
 * so a revert of the flip lands on behaviour that is already proven.
 */

const STRIPE_ENV = {
  ...AUTHZ_ENV,
  CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000',
  CVL_STRIPE_WEBHOOK_SECRET: 'whsec_localonly_0000000000000000',
};

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let owner: Principal;
let stripeCalls: string[] = [];
let checkoutBodies: string[] = [];

const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url);
  stripeCalls.push(u);
  if (/\/checkout\/sessions$/.test(u)) checkoutBodies.push(String(init?.body ?? ''));
  if (/\/v1\/subscriptions\?/.test(u)) return new Response(JSON.stringify({ data: [] }), { status: 200 });
  if (/\/checkout\/sessions$/.test(u)) return new Response(JSON.stringify({ id: 'cs_new', url: 'https://checkout.stripe.com/x' }), { status: 200 });
  return new Response('{}', { status: 500 });
}) as unknown as typeof fetch;

async function listen(paidPlansOpen?: boolean): Promise<{ server: Server; base: string }> {
  const server = createConnectServer({ env: STRIPE_ENV, store: driver, fetchImpl, paidPlansOpen });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const post = (base: string, path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: 'POST', headers: as(owner), body: JSON.stringify(body) });
const meter = async (base: string) =>
  (await (await fetch(`${base}/connect/billing?ws=${ws}`, { headers: as(owner) })).json()) as {
    early_access: boolean;
    tiers: Array<{ key: string; purchasable: boolean }>;
  };
const ledgerRows = () => driver.query<{ id: string }>('select id from credit_ledger where billing_account_id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [ws]);

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;
  await driver.exec(`UPDATE workspaces SET plan = 'free' WHERE id = $1`, [ws]);
  owner = await seedPrincipal(db, 'owner@example.com');
  await grant(db, ws, owner, 'owner');
});

afterAll(async () => {
  await db.close();
});

beforeEach(() => {
  stripeCalls = [];
});

it('the switch ships in the paid-plans-open position', () => {
  expect(PAID_PLANS_OPEN).toBe(true);
});

describe('while paid plans are not open (injected; the pre-launch position)', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => ({ server, base } = await listen(false)));
  afterAll(async () => new Promise((resolve) => server.close(resolve)));

  // Admin A4 (decisions R5 B): no tier figure leaves the server until paid plans open.
  it('the payload says early access and sends no tier at all, while it still names the price book version', async () => {
    const body = await meter(base);
    expect(body.early_access).toBe(true);
    expect(body.tiers).toEqual([]);
    expect((body as unknown as { price_version: number | null }).price_version).toBe(1);
  });

  it('POST /checkout refuses a tier AND a pack with a written 409, asks Stripe nothing, writes nothing', async () => {
    for (const purchase of [{ kind: 'plan', plan: 'pro', interval: 'year' }, { kind: 'topup', packs: 2 }]) {
      const res = await post(base, '/connect/billing/checkout', { ws, ...purchase });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'paid_plans_not_open' });
    }
    expect(stripeCalls).toEqual([]);
    expect(await ledgerRows()).toEqual([]);
  });

  it('POST /change refuses the same way', async () => {
    const res = await post(base, '/connect/billing/change', { ws, plan: 'scale', interval: 'year' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'paid_plans_not_open' });
    expect(stripeCalls).toEqual([]);
  });
});

describe('the default: paid plans are open, checkout is reachable', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => ({ server, base } = await listen()));
  afterAll(async () => new Promise((resolve) => server.close(resolve)));

  it('the payload drops the marker and offers every paid tier but the one on file', async () => {
    const body = await meter(base);
    expect(body.early_access).toBe(false);
    // 0268: the lineup sold is Pro and Scale (Free has nothing to buy); the legacy tier on file is listed, not sold.
    expect(body.tiers.filter((t) => t.purchasable).map((t) => t.key)).toEqual(['pro', 'scale']);
  });

  // guard: CVL-448 (a) — no pack is sold, switch or not, so a pack never reaches Stripe and has no invoice to name;
  // the pack checkout is refused below with the switch on and off.
  it('a pack is refused before Stripe is asked, with the switch off too (CVL-448)', async () => {
    const before = process.env.CVL_PRICING_V2;
    delete process.env.CVL_PRICING_V2;
    try {
      stripeCalls = [];
      const res = await post(base, '/connect/billing/checkout', { ws, kind: 'topup', packs: 2, price_version: 1 });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'packs_not_sold' });
      expect(stripeCalls).toEqual([]);
    } finally {
      if (before !== undefined) process.env.CVL_PRICING_V2 = before;
    }
  });

  it('Pricing v2 on: a pack is refused before Stripe is asked (decisions Q9: no packs)', async () => {
    const before = process.env.CVL_PRICING_V2;
    process.env.CVL_PRICING_V2 = '1';
    try {
      stripeCalls = [];
      const res = await post(base, '/connect/billing/checkout', { ws, kind: 'topup', packs: 2, price_version: 1 });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'packs_not_sold' });
      expect(stripeCalls).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.CVL_PRICING_V2; else process.env.CVL_PRICING_V2 = before;
    }
  });


  it('launch leak 3: GET /prices (credit prices) is 404, switch on or off (CVL-448)', async () => {
    const get = () => fetch(`${base}/connect/billing/prices?ws=${ws}`, { headers: as(owner) });
    const before = process.env.CVL_PRICING_V2;
    try {
      process.env.CVL_PRICING_V2 = '1';
      const on = await get();
      expect(on.status).toBe(404);
      expect(await on.text()).not.toMatch(/credit/i);
      delete process.env.CVL_PRICING_V2;
      // guard: CVL-448 (a) — the credit price list is gone with the switch off too.
      expect((await get()).status).toBe(404);
    } finally {
      if (before === undefined) delete process.env.CVL_PRICING_V2; else process.env.CVL_PRICING_V2 = before;
    }
  });

  it('POST /checkout opens a Stripe session', async () => {
    const res = await post(base, '/connect/billing/checkout', { ws, kind: 'plan', plan: 'pro', interval: 'year', price_version: 1 });
    expect(res.status).toBe(200);
    expect(stripeCalls.some((u) => /\/checkout\/sessions$/.test(u))).toBe(true);
  });

  it('POST /change reaches its own refusals again', async () => {
    const res = await post(base, '/connect/billing/change', { ws, plan: 'scale', interval: 'year' });
    expect(await res.json()).toEqual({ error: 'no_customer' });
  });
});
