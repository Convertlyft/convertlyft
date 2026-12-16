import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { resetFlagReadersForTesting } from '../../../packages/db/src/runtime-flags.ts';
import { DESK_FLAG, deskSiteFlag } from '../lib/desk-routes.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * CVL-916 — "AI AT WORK", THE ROOM'S SWITCH, OVER HTTP.
 *
 *   GET /connect/desk ?ws    200 { on: true } while the room is on for this site; 404 while it is off
 *
 * On is the runtime flag `ai_at_work` (every site) or `ai_at_work_ws_<site id>` (one site). Both are off by default,
 * so the menu entry (which shows only once this read answers) and the room stay away from every site until one is
 * flipped. Who asks is checked before the switch: a stranger learns nothing about a site's switch.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let wsB: string;
let server: Server;
let base: string;
let member: Principal;
let ownerB: Principal;

const get = async (query: string, who?: Principal) => {
  const res = await fetch(`${base}/connect/desk${query}`, { headers: as(who) });
  return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null };
};
const flags = async (...on: string[]) => {
  await driver.exec(`delete from runtime_flags where name like 'ai_at_work%'`);
  for (const name of on) await driver.exec(`insert into runtime_flags (name, enabled) values ($1, true)`, [name]);
  resetFlagReadersForTesting();
};

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('desk', 'https://a.example')).workspace_id;
  wsB = (await db.createWorkspace('somebody else', 'https://b.example')).workspace_id;
  member = await seedPrincipal(db, 'desk-member@example.com');
  ownerB = await seedPrincipal(db, 'desk-owner-b@example.com');
  await grant(db, ws, member, 'member');
  await grant(db, wsB, ownerB, 'owner');
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}, 120_000);
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db?.close();
});

describe('the switch', () => {
  it('is off by default: a member of the site gets 404', async () => {
    await flags();
    expect((await get(`?ws=${ws}`, member)).status).toBe(404);
  });

  it('on for every site: each site\'s own members get { on: true }', async () => {
    await flags(DESK_FLAG);
    expect(await get(`?ws=${ws}`, member)).toEqual({ status: 200, body: { on: true } });
    expect(await get(`?ws=${wsB}`, ownerB)).toEqual({ status: 200, body: { on: true } });
  });

  it('on for one site: that site answers, the other stays 404', async () => {
    await flags(deskSiteFlag(ws));
    expect(await get(`?ws=${ws}`, member)).toEqual({ status: 200, body: { on: true } });
    expect((await get(`?ws=${wsB}`, ownerB)).status).toBe(404);
  });

  it('names one site\'s switch from its id, lower case, no hyphens', () => {
    expect(deskSiteFlag('c324e6cf-892c-4f37-a21b-b147bbf0905b')).toBe('ai_at_work_ws_c324e6cf892c4f37a21bb147bbf0905b');
  });
});

describe('who may ask', () => {
  it('no session is 401, a stranger to the site 403, a missing or malformed site 400, whatever the switch says', async () => {
    for (const on of [[], [DESK_FLAG]]) {
      await flags(...on);
      expect((await get(`?ws=${ws}`)).status).toBe(401);
      expect((await get(`?ws=${ws}`, ownerB)).status).toBe(403);
      expect((await get('', member)).status).toBe(400);
      expect((await get('?ws=not-a-site', member)).status).toBe(400);
    }
  });
});
