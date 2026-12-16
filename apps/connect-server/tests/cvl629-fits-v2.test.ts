import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { setWorkspacePlan } from '../../../packages/db/src/workspace-plan.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * CVL-629: under pricing v2, GET /connect/billing's "fits your usage" sized the last 30 days against the v1 lineup
 * [removed when published: a note that named a real site or a private business detail]
 * visits was told v1 Pro, and the Pro card was never marked as the fit. It is the v2 lineup's now: Free's 5,000 step,
 * then the smallest Pro step, and that Pro card is the recommended one.
 */
let db: ConvertlyftDb;
let driver: PgDriver;
let server: Server;
let base: string;
const was = process.env.CVL_PRICING_V2;

async function account(plan: 'free' | 'pro', visits: number): Promise<{ ws: string; owner: Principal }> {
  const ws = (await db.createWorkspace(`${plan}-${visits}`, `https://${plan}-${visits}.example`)).workspace_id;
  const owner = await seedPrincipal(db, `owner-${plan}-${visits}@example.com`);
  await grant(db, ws, owner, 'owner');
  if (plan === 'pro') await setWorkspacePlan(driver as never, ws, 'pro', 'month', 10_000);
  // The 30-day count billing-page.ts reads first (fresh, so it is not recounted from the empty event tables).
  await driver.exec(
    `insert into account_usage_fit (account_id, from_day, to_day, visits, pages, credits, computed_at)
     select billing_account_id, current_date - 29, current_date, $2, 300, 0, now() from workspaces where id = $1`, [ws, visits]);
  return { ws, owner };
}
const read = async ({ ws, owner }: { ws: string; owner: Principal }) =>
  (await (await fetch(`${base}/connect/billing?ws=${ws}`, { headers: as(owner) })).json()) as {
    fits: { plan: string; visits: number | null; over: boolean };
    tiers: Array<{ key: string; recommended: boolean; current: boolean }>;
  };

beforeAll(async () => {
  process.env.CVL_PRICING_V2 = '1';
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  server = createConnectServer({ env: AUTHZ_ENV, store: driver, paidPlansOpen: true });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
  if (was === undefined) delete process.env.CVL_PRICING_V2; else process.env.CVL_PRICING_V2 = was;
});

describe('fits your usage under pricing v2', () => {
  it('a Pro account at 17,288 visits: Pro at 25,000, never "scale"', async () => {
    const b = await read(await account('pro', 17_288));
    expect(b.fits).toMatchObject({ plan: 'pro', visits: 25_000, over: false });
  });
  it('a Free account at 4,000 visits: Free (v2 Free is 5,000, not v1\'s 3,000)', async () => {
    const b = await read(await account('free', 4_000));
    expect(b.fits).toMatchObject({ plan: 'free', visits: null, over: false });
  });
  it('a Free account at 7,000 visits: Pro at 10,000, and the Pro card is the recommended one', async () => {
    const b = await read(await account('free', 7_000));
    expect(b.fits).toMatchObject({ plan: 'pro', visits: 10_000, over: false });
    expect(b.tiers.find((t) => t.key === 'pro')).toMatchObject({ recommended: true, current: false });
    expect(b.tiers.filter((t) => t.recommended).map((t) => t.key)).toEqual(['pro']);
  });
});
