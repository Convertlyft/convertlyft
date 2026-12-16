import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { setWorkspacePlan } from '../../../packages/db/src/workspace-plan.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/** Pricing v2 V5: POST /connect/billing/auto-scale — owner only, monthly Pro only, at least today's price. */
let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
const was = process.env.CVL_PRICING_V2;

const post = (body: unknown, who: Principal) =>
  fetch(`${base}/connect/billing/auto-scale`, { method: 'POST', headers: as(who), body: JSON.stringify(body) });

beforeAll(async () => {
  process.env.CVL_PRICING_V2 = '1';
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  server = createConnectServer({ env: AUTHZ_ENV, store: driver, paidPlansOpen: true });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
  if (was === undefined) delete process.env.CVL_PRICING_V2; else process.env.CVL_PRICING_V2 = was;
});

describe('auto-scale on and off', () => {
  // CVL-400 (CF-05): the billing right is a read; raising the owner's bill is the owner's alone.
  it('a member holding the billing right still cannot set it', async () => {
    await setWorkspacePlan(driver as never, ws, 'pro', 'month', 25_000);
    await driver.exec('UPDATE workspace_members SET rights = $3 WHERE workspace_id = $1 AND user_id = $2', [ws, member.userId, ['billing']]);
    try {
      expect((await post({ ws, monthly_cap_usd: 49 }, member)).status).toBe(403);
    } finally {
      await driver.exec("UPDATE workspace_members SET rights = '{}' WHERE workspace_id = $1 AND user_id = $2", [ws, member.userId]);
    }
  });

  it('a member cannot touch it', async () => {
    await setWorkspacePlan(driver as never, ws, 'pro', 'month', 25_000);
    expect((await post({ ws, monthly_cap_usd: 49 }, member)).status).toBe(403);
  });
  it('monthly Pro: a $49 limit is stored and read back; below today\'s $29 is refused; null turns it off', async () => {
    await setWorkspacePlan(driver as never, ws, 'pro', 'month', 25_000);
    const on = await post({ ws, monthly_cap_usd: 49.004 }, owner);
    expect([on.status, await on.json()]).toEqual([200, { ok: true, monthly_cap_usd: 49 }]);
    // Round 4 of #1491: the owner's own cap survives the v2 dollar scrub on the billing read (it is theirs, typed by them).
    const read = (await (await fetch(`${base}/connect/billing?ws=${ws}`, { headers: as(owner) })).json()) as { auto_scale?: { monthly_cap_usd: number | null } };
    expect(read.auto_scale?.monthly_cap_usd).toBe(49);
    const low = await post({ ws, monthly_cap_usd: 20 }, owner);
    expect(low.status).toBe(409);
    expect(((await low.json()) as { reason: string }).reason).toMatch(/at least \$29/);
    const off = await post({ ws, monthly_cap_usd: null }, owner);
    expect(await off.json()).toEqual({ ok: true, monthly_cap_usd: null });
  });
  it('yearly billing is refused with the reason; a bad body is a 400', async () => {
    await setWorkspacePlan(driver as never, ws, 'pro', 'year', 25_000);
    const yearly = await post({ ws, monthly_cap_usd: 49 }, owner);
    expect([yearly.status, ((await yearly.json()) as { reason: string }).reason]).toEqual([409, 'Auto-scale works on monthly billing only.']);
    expect((await post({ ws, monthly_cap_usd: 'lots' }, owner)).status).toBe(400);
  });
});
