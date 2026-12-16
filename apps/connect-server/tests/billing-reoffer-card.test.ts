import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * CVL-388 S36b/S37: GET /connect/billing says whether 14 more days of Pro may be taken now
 * (reoffer.available, the same rule as the room's refusals: reoffer-sql.mjs), so Billing can show the offer
 * card the re-offer email links to. Taking it is POST /connect/billing/trial-reoffer; after it the offer is gone.
 */
let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
const before = process.env.CVL_REVERSE_TRIAL;

beforeAll(async () => {
  process.env.CVL_REVERSE_TRIAL = '1';
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  await grant(db, ws, owner, 'owner');
  // A Free account whose reverse trial ended 40 days ago (closed by the refill).
  await driver.exec(
    `INSERT INTO plan_overrides (billing_account_id, plan, plan_visits, source, label, reason, starts_at, ends_at, closed_at, close_reason)
     SELECT billing_account_id, 'pro', 10000, 'promo', 'Pro trial', 'reverse trial (S36a)', now() - interval '54 days', now() - interval '40 days', now() - interval '40 days', 'Trial ended'
       FROM workspaces WHERE id = $1`, [ws]);
  server = createConnectServer({ env: AUTHZ_ENV, store: driver, paidPlansOpen: true });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
  if (before === undefined) delete process.env.CVL_REVERSE_TRIAL; else process.env.CVL_REVERSE_TRIAL = before;
});

const meter = async () => (await (await fetch(`${base}/connect/billing?ws=${ws}`, { headers: as(owner) })).json()) as Record<string, any>;

describe('the Billing offer card flag', () => {
  it('open for a Free account a month past its trial; gone once it is taken', async () => {
    const open = await meter();
    expect(open.reoffer).toEqual({ available: true });
    if (process.env.CVL_DUMP_BILLING) writeFileSync(process.env.CVL_DUMP_BILLING, JSON.stringify(open, null, 1));
    const res = await fetch(`${base}/connect/billing/trial-reoffer`, { method: 'POST', headers: as(owner), body: JSON.stringify({ ws }) });
    expect(res.status).toBe(200);
    expect((await meter()).reoffer).toEqual({ available: false });
  });

  it('dark (CVL_REVERSE_TRIAL unset): no offer, whatever the account', async () => {
    delete process.env.CVL_REVERSE_TRIAL;
    try {
      expect((await meter()).reoffer).toEqual({ available: false });
    } finally {
      process.env.CVL_REVERSE_TRIAL = '1';
    }
  });
});
