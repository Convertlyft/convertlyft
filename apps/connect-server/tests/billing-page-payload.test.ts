import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { setWorkspacePlan } from '../../../packages/db/src/workspace-plan.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * THE PLANS & BILLING PAYLOAD (pricing spec §5.1, §5.3, §5.4). One read,
 * `GET /connect/billing`, carries everything the page draws: the plan on
 * file with its quotas, the three meters, what drew credits this month, the
 * plan that fits the last 30 days, the pack, the auto top-up suggestion, and
 * the lineup sold plus the legacy tier on file. Every figure is the server's;
 * the page types none of them.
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
let server: Server;
let base: string;

const fetchImpl = (async () => new Response('{}', { status: 500 })) as unknown as typeof fetch;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  await grant(db, ws, owner, 'owner');
  await setWorkspacePlan(driver, ws, 'growth', 'month');
  // The lineup is read with paid plans OPEN: while they are closed no tier leaves the server
  // (admin A4, R5 B — billing-early-access.test.ts pins that side).
  server = createConnectServer({ env: STRIPE_ENV, store: driver, fetchImpl, paidPlansOpen: true });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

type Money = { amount: number; currency: string };
interface Body {
  plan: { key: string; visits_per_month: number | null; pages_per_month: number | null; plan_visits: number | null; legacy: boolean } | null;
  credits: null;
  meters: { month: string; visits: { used: number; quota: number | null } } | null;
  fits: { plan: string; visits: number | null; over: boolean; basis: { visits: number; pages: number; credits: number | null; days: number } } | null;
  pack: null;
  tiers: Array<{
    key: string; legacy: boolean; current: boolean; purchasable: boolean; recommended: boolean;
    visits_per_month: number | null; pages_per_month: number | null; replay_note: string;
    steps: Array<{ visits: number; price: Money; price_yearly: Money; credits_per_month: number | null; pages_per_month: number }>;
  }>;
  early_access: boolean;
}

const read = async (): Promise<Body> =>
  (await (await fetch(`${base}/connect/billing?ws=${ws}`, { headers: as(owner) })).json()) as Body;

describe('GET /connect/billing — the page’s one read', () => {
  it('carries the plan on file with its quotas and the legacy flag', async () => {
    const body = await read();
    expect(body.plan).toMatchObject({ key: 'growth', visits_per_month: null, pages_per_month: null, plan_visits: null, legacy: true });
  });

  it('carries the meters and the month’s draws', async () => {
    const body = await read();
    expect(body.meters).not.toBeNull();
    expect(body.meters?.visits).toMatchObject({ used: 0, quota: null });
    // guard: CVL-448 (a) — the month's credit draws were in the credit block, which is null on the wire now.
    expect(body.credits).toBeNull();
  });

  it('names the plan that fits the last 30 days, with the basis it was read from', async () => {
    const body = await read();
    expect(body.fits).toMatchObject({ plan: 'free', visits: null, over: false, basis: { visits: 0, pages: 0, days: 30 } });
    // guard: CVL-448 (a) — the basis keeps its credits key as contract, always null.
    expect(body.fits?.basis.credits).toBeNull();
  });

  it('publishes no pack and no auto top-up block (removed, CVL-388 S30; packs CVL-448)', async () => {
    const body = await read();
    // guard: CVL-448 (a) — no pack is sold, switch or not.
    expect(body.pack).toBeNull();
    expect('auto_topup' in body).toBe(false);
  });

  it('lists the lineup sold, then the legacy tier on file, and marks the fit', async () => {
    const body = await read();
    expect(body.tiers.map((t) => t.key)).toEqual(['free', 'pro', 'scale', 'growth']);
    const growth = body.tiers.find((t) => t.key === 'growth')!;
    expect(growth).toMatchObject({ legacy: true, current: true, purchasable: false });
    const free = body.tiers.find((t) => t.key === 'free')!;
    expect(free).toMatchObject({ legacy: false, current: false, recommended: true, visits_per_month: 3_000, pages_per_month: 50 });
    // Owner 2026-10-20: every visit on every plan, so Free says the same as the paid tiers.
    expect(free.replay_note).toBe('Replay on every visit.');
    const scale = body.tiers.find((t) => t.key === 'scale')!;
    expect(scale.steps).toHaveLength(6);
    // guard: CVL-448 (a) — credits_per_month stays as contract, always null.
    expect(scale.steps[0]).toEqual({ visits: 25_000, price: { amount: 129, currency: 'USD' }, price_yearly: { amount: 1_290, currency: 'USD' }, credits_per_month: null, pages_per_month: 20_000 });
    expect(scale.steps[5]?.visits).toBe(1_000_000);
    expect(scale.visits_per_month).toBe(25_000);
    // Open: the legacy tier on file is listed, never purchasable.
    expect(body.early_access).toBe(false);
    expect(growth.purchasable).toBe(false);
  });

  it('a Scale account reads its step on the plan and on the tier', async () => {
    await setWorkspacePlan(driver, ws, 'scale', 'year', 100_000);
    const body = await read();
    expect(body.plan).toMatchObject({ key: 'scale', visits_per_month: 100_000, pages_per_month: 40_000, plan_visits: 100_000, legacy: false });
    expect(body.tiers.map((t) => t.key)).toEqual(['free', 'pro', 'scale']);
    expect(body.tiers.find((t) => t.key === 'scale')).toMatchObject({ current: true, visits_per_month: 100_000 });
    await setWorkspacePlan(driver, ws, 'growth', 'month');
  });

});
