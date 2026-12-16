import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { clearDetectCache } from '../lib/install-routes.ts';
import { createConnectServer } from '../server.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * 2026-10-16 audit: the server is built WITHOUT `fetchImpl` in production, and
 * used to fall back to the global `fetch` and hand it to the install reads —
 * overriding their SEC-03 `pinnedFetch` default, so a site_url whose name
 * rebinds to 127.0.0.1 between the guard's lookup and the request reached it.
 * The owner-typed address must never go through the global fetch.
 */

const realFetch = globalThis.fetch;
const outbound: string[] = [];
let db: ConvertlyftDb;
let server: Server;
let base: string;
let owner: Principal;
let ws: string;

beforeAll(async () => {
  vi.stubGlobal('fetch', ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const target = String(input instanceof Request ? input.url : input);
    if (!target.startsWith('http://127.0.0.1')) outbound.push(target);
    return realFetch(input, init);
  }) as typeof fetch);
  db = await ConvertlyftDb.openInMemory();
  const driver = db.rawDriver() as unknown as PgDriver;
  owner = await seedPrincipal(db, 'pinned-owner@example.com');
  // `.invalid` never resolves, so the pinned path fails offline instead of dialling.
  ws = (await db.createWorkspace('pinned', 'https://rebind.invalid')).workspace_id;
  await grant(db, ws, owner, 'owner');
  server = createConnectServer({ env: AUTHZ_ENV, store: driver, installLookup: async () => ['93.184.216.34'] });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
  vi.unstubAllGlobals();
});

describe('install reads in the production wiring', () => {
  it('detect never reads the site through the global fetch', async () => {
    clearDetectCache();
    await realFetch(`${base}/connect/install/detect?ws=${ws}`, { headers: as(owner) });
    expect(outbound.filter((u) => u.includes('rebind.invalid'))).toEqual([]);
  });

  it('check never reads the site through the global fetch', async () => {
    await realFetch(`${base}/connect/install/check`, {
      method: 'POST',
      headers: as(owner),
      body: JSON.stringify({ ws }),
    });
    expect(outbound.filter((u) => u.includes('rebind.invalid'))).toEqual([]);
  });
});
