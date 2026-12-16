import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * Home's "Edit tiles" (touch-ups #1, 0273): which three metrics a person put in
 * Home's tiles, saved per person per workspace.
 *
 *   GET  /connect/home-tiles?ws=   { tiles: string[3] | null }  null = never chose
 *   POST /connect/home-tiles       { ws, tiles }                -> { tiles }
 *
 * MEMBER on the write too: it changes one row, the caller's own, and no input
 * names a user. NO `Origin` HEADER IS SENT — see `authz-fixtures.ts`.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
let stranger: Principal;

const get = (headers: Record<string, string>) => fetch(`${base}/connect/home-tiles?ws=${ws}`, { headers });
const post = (body: unknown, headers: Record<string, string>) =>
  fetch(`${base}/connect/home-tiles`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const rows = () =>
  driver.query<{ user_id: string; tiles: string[] }>(`select user_id, tiles from home_tile_prefs where workspace_id = $1 order by user_id`, [ws]);

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('tiles', 'https://shop.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  stranger = await seedPrincipal(db, 'stranger@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  await driver.exec('DELETE FROM home_tile_prefs WHERE workspace_id = $1', [ws]);
});

describe('home tiles', () => {
  it('a person who never chose reads null, so Home shows its default three', async () => {
    const res = await get(as(member));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tiles: null });
  });

  it('the choice persists across reads, and replacing it keeps one row', async () => {
    const res = await post({ ws, tiles: ['direct', 'mobile', 'conversions'] }, as(member));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tiles: ['direct', 'mobile', 'conversions'] });
    expect(await (await get(as(member))).json()).toEqual({ tiles: ['direct', 'mobile', 'conversions'] });
    await post({ ws, tiles: ['sessions', 'orders', 'events'] }, as(member));
    expect(await (await get(as(member))).json()).toEqual({ tiles: ['sessions', 'orders', 'events'] });
    expect(await rows()).toEqual([{ user_id: member.userId, tiles: ['sessions', 'orders', 'events'] }]);
  });

  it('is per person: one member’s choice is not another’s, and a body naming someone else writes the caller’s row', async () => {
    await post({ ws, tiles: ['direct', 'mobile', 'conversions'], user_id: owner.userId }, as(member));
    expect(await (await get(as(owner))).json()).toEqual({ tiles: null });
    expect(await rows()).toEqual([{ user_id: member.userId, tiles: ['direct', 'mobile', 'conversions'] }]);
  });

  it('refuses a non-member with 403 and an anonymous caller with 401, and writes nothing', async () => {
    expect((await get(as(stranger))).status).toBe(403);
    expect((await post({ ws, tiles: ['a', 'b', 'c'] }, as(stranger))).status).toBe(403);
    expect((await get(as())).status).toBe(401);
    expect((await post({ ws, tiles: ['a', 'b', 'c'] }, as())).status).toBe(401);
    expect(await rows()).toEqual([]);
  });

  // CVL-388 S10 (0385): Home's four slots save as four; three still saves for a page open on the old code.
  it('saves Home’s four slots', async () => {
    const res = await post({ ws, tiles: ['sessions', 'conversions', 'resultRate', 'google'] }, as(member));
    expect(res.status).toBe(200);
    expect(await (await get(as(member))).json()).toEqual({ tiles: ['sessions', 'conversions', 'resultRate', 'google'] });
  });

  it('refuses anything but three or four different metric names, and a missing workspace', async () => {
    for (const tiles of [['a', 'b'], ['a', 'a', 'b'], ['a', 'b', 'c', 'c'], ['a', 'b', 'c', 'd', 'e'], ['a', 'b', 3], 'abc', null, ['a', 'b', 'x y'], ['a', 'b', '']]) {
      expect((await post({ ws, tiles }, as(owner))).status, JSON.stringify(tiles)).toBe(400);
    }
    expect((await post({ tiles: ['a', 'b', 'c'] }, as(owner))).status).toBe(400);
    expect(await rows()).toEqual([]);
  });
});
