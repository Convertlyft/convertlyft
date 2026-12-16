import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import { bindConnection, setConnectionAsset, type PgDriver } from '../lib/connections-store.ts';
import { resetConnectDebounceForTesting } from '../lib/connect-channels.ts';
import { resetPipedreamTokenCacheForTesting } from '../lib/pipedream.ts';
import { gscReadCache } from '../lib/read-cache.ts';
import { GSC_PAGE_LIMIT } from '../lib/gsc-performance-shape.ts';
import { JWT_SECRET, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

// SEO wave 4 (C): GET /connect/google_search_console/performance end to end.
// pglite carries the real schema; a fake fetch plays Pipedream and Google
// behind the proxy and records every searchAnalytics body it was sent, so each
// test can say exactly what Google was asked — and that the default view asked
// it nothing.

const ENV = {
  PREVIEW_BASE_URL: 'http://localhost:3000',
  PIPEDREAM_CLIENT_ID: 'pd-route-test',
  PIPEDREAM_CLIENT_SECRET: 'pd-secret-test',
  PIPEDREAM_PROJECT_ID: 'proj-route',
  SUPABASE_JWT_SECRET: JWT_SECRET,
};
const SITE = 'sc-domain:site.example';

type Body = { dimensions?: string[]; dimensionFilterGroups?: unknown; rowLimit?: number; startDate?: string; endDate?: string };
let asked: Body[] = [];
let pageRows: Array<{ keys: string[]; clicks: number; impressions: number; ctr: number; position: number }> = [];
let refuse: number | null = null;

const fetchImpl = (async (url: string, init?: RequestInit) => {
  const u = String(url);
  const answer = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body ?? {}),
  });
  if (u.includes('/oauth/token')) return answer(200, { access_token: 'plat-tok', expires_in: 3600 });
  if (u.includes('/accounts?external_user_id=')) return answer(200, { data: [] });
  if (u.includes('/proxy/')) {
    const body = JSON.parse((init?.body as string) ?? '{}') as Body;
    asked.push(body);
    if (refuse) return answer(refuse, { error: { status: 'RESOURCE_EXHAUSTED', message: 'quota' } });
    const dim = body.dimensions?.[0];
    if (dim === 'query') return answer(200, { rows: [{ keys: ['site example'], clicks: 9, impressions: 120, ctr: 0.075, position: 2.4 }] });
    if (dim === 'country') return answer(200, { rows: [{ keys: ['are'], clicks: 5, impressions: 80 }, { keys: ['usa'], clicks: 1, impressions: 90 }] });
    return answer(200, { rows: pageRows });
  }
  throw new Error(`unexpected fetch: ${u}`);
}) as unknown as typeof fetch;

let db: ConvertlyftDb;
let driver: PgDriver;
let server: Server;
let base: string;
let owner: Principal;
const authed: Record<string, string> = {};
const get = (path: string) => fetch(`${base}${path}`, { headers: authed });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const read = async (path: string): Promise<{ status: number; body: any; bytes: number }> => {
  const res = await get(path);
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text), bytes: Buffer.byteLength(text) };
};

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = (db as unknown as { driver: PgDriver }).driver;
  owner = await seedPrincipal(db, 'owner@example.com');
  authed.cookie = owner.cookie;
});
beforeEach(async () => {
  resetConnectDebounceForTesting();
  resetPipedreamTokenCacheForTesting();
  gscReadCache.clear();
  asked = [];
  refuse = null;
  pageRows = [
    { keys: ['https://site.example/'], clicks: 12, impressions: 300, ctr: 0.04, position: 5 },
    { keys: ['https://site.example/pricing'], clicks: 3, impressions: 100, ctr: 0.03, position: 9 },
  ];
  server = createConnectServer({ env: ENV, store: driver, fetchImpl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise((resolve) => server?.close(resolve));
});
afterAll(async () => {
  await new Promise((resolve) => server?.close(resolve));
});

/** A connected workspace whose copy covers 2026-08-01 .. 2026-09-30. */
async function connected(capture = true): Promise<string> {
  const ws = (await db.createWorkspace('gsc depth', 'https://site.example')).workspace_id;
  await grant(db, ws, owner, 'owner');
  await bindConnection(driver, ws, 'google_search_console', 'production', 'apn_1');
  await setConnectionAsset(driver, ws, 'google_search_console', 'production', SITE, 'site.example', 'apn_1');
  if (!capture) return ws;
  await driver.query(
    `insert into gsc_capture_coverage (workspace_id, site_url, search_type, covered_from, covered_through)
     values ($1, $2, 'web', '2026-08-01', '2026-09-30')`, [ws, SITE]);
  const row = (day: string, page: string, clicks: number, impressions: number, position: number) => driver.query(
    `insert into gsc_page_day (workspace_id, site_url, search_type, day, page, clicks, impressions, ctr, position, fetched_by_sha)
     values ($1, $2, 'web', $3::date, $4, $5, $6, 0, $7, 'test')`, [ws, SITE, day, page, clicks, impressions, position]);
  await row('2026-09-25', 'https://site.example/', 8, 200, 4); // this week
  await row('2026-09-28', 'https://site.example/pricing', 2, 100, 10); // this week
  await row('2026-09-20', 'https://site.example/', 5, 100, 6); // the week before
  await row('2026-08-02', 'https://site.example/', 40, 400, 3); // long ago
  return ws;
}

const perf = (ws: string, q: string) => `/connect/google_search_console/performance?ws=${ws}&${q}`;

describe('the default view is the copy, and asks Google nothing', () => {
  it('7 days ending on the copy’s last day, beside the 7 days before, with the pages', async () => {
    const ws = await connected();
    const { status, body } = await read(perf(ws, 'range=7'));
    expect(status).toBe(200);
    expect(asked).toEqual([]);
    expect(body.current).toMatchObject({ from: '2026-09-24', to: '2026-09-30', source: 'stored', partial: false });
    expect(body.current.totals).toEqual({ clicks: 10, impressions: 300, ctr: 10 / 300, position: (800 + 1000) / 300 });
    expect(body.previous).toMatchObject({ from: '2026-09-17', to: '2026-09-23', source: 'stored' });
    expect(body.previous.totals).toEqual({ clicks: 5, impressions: 100, ctr: 0.05, position: 6 });
    expect(body.pages.map((p: { path: string }) => p.path)).toEqual(['/', '/pricing']);
    expect(body).toMatchObject({ trackerJoined: true, pagesListed: 2, pagesTotal: 2, filters: { device: null, country: null } });
  });

  it('a period before the copy begins is said to be not held, never read as zeros', async () => {
    const ws = await connected();
    const { body } = await read(perf(ws, 'range=90'));
    expect(asked).toEqual([]);
    expect(body.current).toMatchObject({ from: '2026-08-01', to: '2026-09-30', source: 'stored', partial: true });
    expect(body.previous).toMatchObject({ source: 'not_held', totals: null });
  });

  it('no copy yet: not_captured, and still nothing asked of Google', async () => {
    const ws = await connected(false);
    const { status, body } = await read(perf(ws, 'range=28'));
    expect(status).toBe(409);
    expect(body.status).toBe('not_captured');
    expect(asked).toEqual([]);
  });
});

describe('Google, live, only for what the copy cannot hold', () => {
  it('a device or country split goes to Google with the filter, both periods, and leaves our tracker off', async () => {
    const ws = await connected();
    const { status, body } = await read(perf(ws, 'range=7&device=mobile&country=ARE'));
    expect(status).toBe(200);
    expect(asked).toHaveLength(2);
    for (const b of asked) {
      expect(b.dimensions).toEqual(['page']);
      expect(b.dimensionFilterGroups).toEqual([{ filters: [
        { dimension: 'device', operator: 'equals', expression: 'MOBILE' },
        { dimension: 'country', operator: 'equals', expression: 'are' },
      ] }]);
    }
    expect(asked.map((b) => [b.startDate, b.endDate])).toEqual([['2026-09-24', '2026-09-30'], ['2026-09-17', '2026-09-23']]);
    expect(body.current).toMatchObject({ source: 'live', totals: { clicks: 15, impressions: 400 } });
    expect(body.trackerJoined).toBe(false);
    expect(body.pages.every((p: { site: unknown }) => p.site === null)).toBe(true);
  });

  it('the same view again is kept: Google is asked once', async () => {
    const ws = await connected();
    await read(perf(ws, 'range=7&device=DESKTOP'));
    await read(perf(ws, 'range=7&device=DESKTOP'));
    expect(asked).toHaveLength(2); // two periods, one time
  });

  it('dates outside the copy go to Google only when the owner asked for them (live=1)', async () => {
    const ws = await connected();
    await read(perf(ws, 'from=2026-09-20&to=2026-10-03'));
    expect(asked).toEqual([]);
    const { body } = await read(perf(ws, 'from=2026-09-20&to=2026-10-03&live=1'));
    expect(body.current).toMatchObject({ from: '2026-09-20', to: '2026-10-03', source: 'live' });
    expect(body.previous).toMatchObject({ from: '2026-09-06', to: '2026-09-19', source: 'stored' });
    expect(asked).toHaveLength(1);
  });

  it('search terms and countries: one call each, bounded, the country list ignoring its own filter', async () => {
    const ws = await connected();
    const terms = await read(perf(ws, 'range=28&only=queries&device=TABLET'));
    expect(terms.body.queries).toEqual([{ query: 'site example', clicks: 9, impressions: 120, ctr: 0.075, position: 2.4 }]);
    expect(asked[0]).toMatchObject({ dimensions: ['query'], rowLimit: 1000 });
    const countries = await read(perf(ws, 'range=28&only=countries&country=usa'));
    expect(countries.body.countries.map((c: { country: string }) => c.country)).toEqual(['usa', 'are']);
    expect(asked[1]).toMatchObject({ dimensions: ['country'], rowLimit: 250 });
    expect(asked[1]!.dimensionFilterGroups).toBeUndefined();
  });

  it('a busy property: the table stops at the page limit, the totals count every row, under 2 MB', async () => {
    const ws = await connected();
    pageRows = Array.from({ length: 25000 }, (_, i) => ({
      keys: [`https://site.example/a-rather-long-section-name/and-a-longer-product-slug-${i}`], clicks: i % 7, impressions: 10 + (i % 13), ctr: 0, position: 8,
    }));
    const { body, bytes } = await read(perf(ws, 'range=28&device=MOBILE'));
    expect(body.pages).toHaveLength(GSC_PAGE_LIMIT);
    expect(body).toMatchObject({ pagesListed: GSC_PAGE_LIMIT, pagesTotal: 25000 });
    expect(body.current.totals.impressions).toBe(pageRows.reduce((a, r) => a + r.impressions, 0));
    expect(bytes).toBeLessThan(2 * 1024 * 1024);
  });

  it('Google refusing on quota says so, and keeps nothing', async () => {
    const ws = await connected();
    refuse = 429;
    const { status, body } = await read(perf(ws, 'range=7&device=MOBILE'));
    expect(status).toBe(409);
    expect(body.status).toBe('rate_limited');
  });
});

describe('refusals', () => {
  it('bad filters, windows and kinds are 400; a stranger is refused; no connection is 409', async () => {
    const ws = await connected();
    expect((await get(perf(ws, 'device=phone'))).status).toBe(400);
    expect((await get(perf(ws, 'country=ae'))).status).toBe(400);
    expect((await get(perf(ws, 'range=30'))).status).toBe(400);
    expect((await get(perf(ws, 'from=2026-09-30&to=2026-09-01'))).status).toBe(400);
    expect((await get(perf(ws, 'only=everything'))).status).toBe(400);
    const stranger = await fetch(`${base}${perf(ws, 'range=7')}`);
    expect([401, 403]).toContain(stranger.status);
    const bare = (await db.createWorkspace('none', 'https://site.example')).workspace_id;
    await grant(db, bare, owner, 'owner');
    const none = await read(perf(bare, 'range=7'));
    expect(none.status).toBe(409);
    expect(none.body.status).toBe('disconnected');
    expect(asked).toEqual([]);
  });
});
