import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * A SHOPIFY-BILLED ACCOUNT NEVER REACHES STRIPE (pricing v2 S2; Shopify App
 * Store rule 1.2.1: a merchant who installed from the App Store is billed
 * through Shopify). Every money door answers 409 billed_by_shopify to the
 * owner, before Stripe is asked for anything, and changes nothing. The same
 * doors still work for an account billed through Stripe.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let base: string;
let server: Server;
let shopWs: string;
let siteWs: string;
let owner: Principal;
let siteOwner: Principal;

const post = (path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: 'POST', headers: as(owner), body: JSON.stringify(body) });

const ledgerAndCap = async (ws: string) =>
  driver.query(
    `SELECT a.credit_topup_monthly_cap_usd::text AS cap, a.stripe_customer_id, a.plan,
            (SELECT count(*) FROM credit_ledger l WHERE l.billing_account_id = a.id)::int AS receipts
       FROM billing_accounts a WHERE a.id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`,
    [ws],
  );

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  owner = await seedPrincipal(db, 'shop-owner@example.com');
  shopWs = (await db.createWorkspace('the shop', 'https://shop.example')).workspace_id;
  await grant(db, shopWs, owner, 'owner');
  await driver.exec(
    `UPDATE billing_accounts SET billing_source = 'shopify' WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`,
    [shopWs],
  );

  siteOwner = await seedPrincipal(db, 'site-owner@example.com');
  siteWs = (await db.createWorkspace('a site', 'https://site.example')).workspace_id;
  await grant(db, siteWs, siteOwner, 'owner');

  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

describe('Stripe money doors refuse a Shopify-billed account', () => {
  const doors: [string, (ws: string) => unknown][] = [
    ['/connect/billing/checkout', (ws) => ({ ws, kind: 'tier', tier: 'pro', interval: 'month' })],
    ['/connect/billing/portal', (ws) => ({ ws })],
    ['/connect/billing/change', (ws) => ({ ws, plan: 'pro', interval: 'month' })],
    ['/connect/billing/downgrade', (ws) => ({ ws, plan: 'free' })],
    ['/connect/billing/keep', (ws) => ({ ws })],
    ['/connect/billing/promo', (ws) => ({ ws, code: 'ANYCODE', apply: true })],
  ];

  for (const [path, body] of doors) {
    it(`${path}: 409 billed_by_shopify, nothing changed`, async () => {
      const before = await ledgerAndCap(shopWs);
      const res = await post(path, body(shopWs));
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: 'billed_by_shopify' });
      expect(await ledgerAndCap(shopWs)).toEqual(before);
    });
  }

  it('a Stripe-billed account is not refused for being Shopify-billed', async () => {
    const res = await fetch(`${base}/connect/billing/portal`, {
      method: 'POST',
      headers: as(siteOwner),
      body: JSON.stringify({ ws: siteWs }),
    });
    expect(await res.json().catch(() => ({}))).not.toMatchObject({ error: 'billed_by_shopify' });
  });
});
