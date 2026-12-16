import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { attachBillingAccount } from '../../../packages/db/src/workspace-plan.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/** CVL-388 S36b — POST /connect/billing/trial-reoffer: the owner takes the re-offer; nobody else can. */
let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
const before = process.env.CVL_REVERSE_TRIAL;

beforeAll(async () => {
  process.env.CVL_REVERSE_TRIAL = '1';
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('direct', 'https://direct.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@direct.example');
  member = await seedPrincipal(db, 'member@direct.example');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  await attachBillingAccount(driver as never, ws, owner.userId);
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
  if (before === undefined) delete process.env.CVL_REVERSE_TRIAL; else process.env.CVL_REVERSE_TRIAL = before;
});

const press = (who: Principal) => fetch(`${base}/connect/billing/trial-reoffer`, { method: 'POST', headers: as(who), body: JSON.stringify({ ws }) });

describe('POST /connect/billing/trial-reoffer', () => {
  it('409 when the account was never offered it (no reverse trial behind it)', async () => {
    const r = await press(owner);
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: 'reoffer_unavailable' });
  });

  it('a member is refused (only the owner starts a trial); the owner starts 14 days of Pro', async () => {
    await driver.exec(
      `insert into plan_overrides (billing_account_id, plan, plan_visits, source, label, reason, starts_at, ends_at, closed_at, close_reason)
       select billing_account_id, 'pro', 10000, 'promo', 'Pro trial', 'reverse trial (S36a)',
              now() - interval '45 days', now() - interval '31 days', now() - interval '31 days', 'Trial ended'
         from workspaces where id = $1`, [ws]);
    expect((await press(member)).status).toBe(403);
    const r = await press(owner);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, trial: { plan: 'pro' } });
    const [p] = await driver.query<{ p: string }>('select public.cvl_effective_plan(billing_account_id) as p from workspaces where id = $1', [ws]);
    expect(p!.p).toBe('pro');
    // Pressed again while the trial runs: not offered.
    expect((await press(owner)).status).toBe(409);
  });
});
