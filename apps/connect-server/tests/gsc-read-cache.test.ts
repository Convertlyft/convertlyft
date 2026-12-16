import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import { bindConnection, setConnectionAsset, type PgDriver } from '../lib/connections-store.ts';
import { resetConnectDebounceForTesting } from '../lib/connect-channels.ts';
import { resetPipedreamTokenCacheForTesting } from '../lib/pipedream.ts';
import { GSC_READ_TTL_MS, createReadCache, gscReadCache } from '../lib/read-cache.ts';
import { JWT_SECRET, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * Fix batch m3-4 (Analytics, issue 4): every Analytics load read Search
 * Console live, uncached — three Google calls through the proxy, plus an
 * UPDATE of connections and an INSERT into connection_usage (vault.ts) — and
 * the page asked at least twice per load. Measured: 29 'retrieval' rows written
 * in one hour by ~10 audit loads; 2.5-7.8 s a read.
 *
 * Google's numbers here are `dataState: 'final'` and do not move inside five
 * minutes, so the read is kept that long per (workspace, window). The role
 * check still runs on every request; a change of property or a revoke drops
 * what was kept for that workspace.
 */

describe('createReadCache', () => {
  it('keeps a value for its time to live and not a moment longer', () => {
    let t = 0;
    const cache = createReadCache<string>({ ttlMs: 1000, now: () => t });
    cache.set('a', 'one');
    t = 999;
    expect(cache.get('a')).toBe('one');
    t = 1000;
    expect(cache.get('a')).toBeUndefined();
  });

  it('forgets every key under a prefix, and only those', () => {
    const cache = createReadCache<number>({ ttlMs: 1000, now: () => 0 });
    cache.set('production|ws-1|a', 1);
    cache.set('production|ws-1|b', 2);
    cache.set('production|ws-2|a', 3);
    cache.forget('production|ws-1|');
    expect(cache.get('production|ws-1|a')).toBeUndefined();
    expect(cache.get('production|ws-1|b')).toBeUndefined();
    expect(cache.get('production|ws-2|a')).toBe(3);
  });

  it('holds at most `max` entries, dropping the oldest first', () => {
    const cache = createReadCache<number>({ ttlMs: 1000, max: 2, now: () => 0 });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('c')).toBe(3);
  });

  it('the Search Console read is kept five minutes', () => {
    expect(GSC_READ_TTL_MS).toBe(5 * 60_000);
  });
});

const ENV = {
  PREVIEW_BASE_URL: 'http://localhost:3000',
  PIPEDREAM_CLIENT_ID: 'pd-cache-test',
  PIPEDREAM_CLIENT_SECRET: 'pd-secret-test',
  PIPEDREAM_PROJECT_ID: 'proj-cache',
  SUPABASE_JWT_SECRET: JWT_SECRET,
};
const SITE = 'https://site.example/';
const ROWS = [{ keys: [SITE], clicks: 12, impressions: 300, ctr: 0.04, position: 5.2 }];

/** Pipedream and Google behind the proxy, counting every proxied Google call. */
function fakeVendors() {
  const proxied: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = String(url);
    const answer = (status: number, body: unknown) => ({
      ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body),
    });
    if (u.includes('/oauth/token')) return answer(200, { access_token: 'plat-tok', expires_in: 3600 });
    if (u.includes('/accounts?external_user_id=')) return answer(200, { data: [] });
    if (/\/accounts\/[^?]+$/.test(u) && init?.method === 'DELETE') return answer(200, {});
    if (u.includes('/proxy/')) {
      const upstream = Buffer.from(/\/proxy\/([^?]+)/.exec(u)![1]!, 'base64url').toString('utf8');
      if (upstream.endsWith('/webmasters/v3/sites')) {
        return answer(200, { siteEntry: [{ siteUrl: SITE, permissionLevel: 'siteOwner' }, { siteUrl: 'sc-domain:site.example', permissionLevel: 'siteOwner' }] });
      }
      if (upstream.includes('searchAnalytics/query')) {
        proxied.push(upstream);
        return answer(200, { rows: ROWS });
      }
    }
    throw new Error(`unexpected fetch: ${u}`);
  }) as unknown as typeof fetch;
  return { proxied, fetchImpl };
}

let db: ConvertlyftDb;
let driver: PgDriver;
let owner: Principal;
let server: Server;
let base: string;
let proxied: string[];
const headers: Record<string, string> = { 'content-type': 'application/json' };

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = (db as unknown as { driver: PgDriver }).driver;
  owner = await seedPrincipal(db, 'cache-owner@example.com');
  headers.cookie = owner.cookie;
});

beforeEach(async () => {
  resetConnectDebounceForTesting();
  resetPipedreamTokenCacheForTesting();
  gscReadCache.clear();
  const vendors = fakeVendors();
  proxied = vendors.proxied;
  server = createConnectServer({ env: ENV, store: driver, fetchImpl: vendors.fetchImpl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
});

afterAll(() => gscReadCache.clear());

async function connectedWorkspace(): Promise<string> {
  const ws = (await db.createWorkspace('gsc cache test', 'https://site.example')).workspace_id;
  await grant(db, ws, owner, 'owner');
  await bindConnection(driver, ws, 'google_search_console', 'production', 'apn_1');
  await setConnectionAsset(driver, ws, 'google_search_console', 'production', SITE, SITE, 'apn_1');
  return ws;
}

const read = (ws: string, query = 'from=2026-08-01&to=2026-08-20', h = headers) =>
  fetch(`${base}/connect/google_search_console/data?ws=${ws}&${query}`, { headers: h });
const body = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;
const usageRows = async (ws: string): Promise<number> =>
  Number((await driver.query<{ n: number }>('select count(*)::int n from connection_usage where workspace_id = $1', [ws]))[0]!.n);

describe('GET /connect/google_search_console/data is kept five minutes', () => {
  it('a second read of the same window asks Google nothing and writes nothing', async () => {
    const ws = await connectedWorkspace();
    const first = await read(ws);
    expect(first.status).toBe(200);
    expect(proxied).toHaveLength(3); // page, query and date reads
    expect(await usageRows(ws)).toBe(1);

    const second = await read(ws);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual(await first.json());
    expect(proxied, 'the second read went to Google again').toHaveLength(3);
    expect(await usageRows(ws), 'the second read wrote connection_usage again').toBe(1);
  });

  it('a different window is its own read', async () => {
    const ws = await connectedWorkspace();
    await read(ws);
    await read(ws, 'from=2026-08-02&to=2026-08-20');
    expect(proxied).toHaveLength(6);
  });

  it('the search-terms-only read is not answered with the full read, or the other way round', async () => {
    const ws = await connectedWorkspace();
    await read(ws);
    const terms = await read(ws, 'from=2026-08-01&to=2026-08-20&only=queries');
    expect((await body(terms)).pages).toBeUndefined();
    expect(proxied).toHaveLength(4);
  });

  it('still refuses somebody who is not signed in, whatever is kept', async () => {
    const ws = await connectedWorkspace();
    await read(ws);
    const anonymous = await read(ws, 'from=2026-08-01&to=2026-08-20', { 'content-type': 'application/json' });
    expect(anonymous.status).toBe(401);
  });

  it('pointing the workspace at another property drops what was kept', async () => {
    const ws = await connectedWorkspace();
    await read(ws);
    const pick = await fetch(`${base}/connect/google_search_console/asset`, {
      method: 'POST', headers, body: JSON.stringify({ ws, asset_ref: 'sc-domain:site.example' }),
    });
    expect(pick.status).toBe(200);
    const after = await read(ws);
    expect((await body(after)).site).toBe('sc-domain:site.example');
    expect(proxied).toHaveLength(6);
  });

  it('a revoke drops what was kept, so the next read says disconnected', async () => {
    const ws = await connectedWorkspace();
    await read(ws);
    const revoke = await fetch(`${base}/connect/google_search_console/revoke`, {
      method: 'POST', headers, body: JSON.stringify({ ws }),
    });
    expect(revoke.status).toBe(200);
    const after = await read(ws);
    expect(after.status).toBe(200); // QA-012b: a typed state (disconnected) is a 200
    expect((await body(after)).status).toBe('disconnected');
  });
});
