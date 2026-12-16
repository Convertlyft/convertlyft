import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { resetFlagReadersForTesting } from '../../../packages/db/src/runtime-flags.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

// CVL-540 — SEO reports spend a credit a page, so credit packs ($10 = 5,000) are sold while the runtime flag
// seo_reports is on. Off (the default), a pack is refused before Stripe is asked, exactly as CVL-448 (a) left it.

const STRIPE_ENV = { ...AUTHZ_ENV, CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: 'whsec_localonly_0000000000000000' };
let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let owner: Principal;
let server: Server;
let base: string;
let bodies: string[] = [];

const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url);
  if (/\/v1\/subscriptions\?/.test(u)) return new Response(JSON.stringify({ data: [] }), { status: 200 });
  if (/\/checkout\/sessions$/.test(u)) { bodies.push(String(init?.body ?? '')); return new Response(JSON.stringify({ id: 'cs_1', url: 'https://checkout.stripe.com/x' }), { status: 200 }); }
  if (/\/v1\/customers$/.test(u)) return new Response(JSON.stringify({ id: 'cus_1' }), { status: 200 });
  return new Response('{}', { status: 200 });
}) as unknown as typeof fetch;

const flag = async (on: boolean) => {
  await driver.exec(`insert into runtime_flags (name, enabled) values ('seo_reports', ${on}) on conflict (name) do update set enabled = ${on}`);
  resetFlagReadersForTesting();
};
const buy = () => fetch(`${base}/connect/billing/checkout`, { method: 'POST', headers: as(owner), body: JSON.stringify({ ws, kind: 'topup', packs: 1, price_version: 1 }) });

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('reports', 'https://a.example')).workspace_id;
  await driver.exec(`UPDATE workspaces SET plan = 'free' WHERE id = $1`, [ws]);
  owner = await seedPrincipal(db, 'owner@example.com');
  await grant(db, ws, owner, 'owner');
  server = createConnectServer({ env: STRIPE_ENV, store: driver, fetchImpl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise((r) => server.close(r)); await db.close(); });
beforeEach(() => { bodies = []; });

it('seo_reports off: a pack is refused before Stripe is asked', async () => {
  await flag(false);
  const res = await buy();
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: 'packs_not_sold' });
  expect(bodies).toEqual([]);
});

it('seo_reports on: one pack goes to Stripe Checkout as a one-off payment of $10', async () => {
  await flag(true);
  const res = await buy();
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ url: 'https://checkout.stripe.com/x' });
  expect(bodies).toHaveLength(1);
  const sent = new URLSearchParams(bodies[0]);
  expect(sent.get('mode')).toBe('payment');
  expect([...sent.entries()].some(([k, v]) => /cvl_kind/.test(k) && v === 'topup')).toBe(true);
  expect([...sent.entries()].some(([k, v]) => /unit_amount/.test(k) && v === '1000')).toBe(true);
});
