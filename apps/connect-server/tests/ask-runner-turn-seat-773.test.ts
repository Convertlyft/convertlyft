/**
 * CVL-773 (Orch, review of #2137): read steps and cancel on a turn id in the caller's own workspace. A member WITHOUT
 * the ai_spend right used to get 403 for any runner turn id there and 404 for a missing one, so they could tell that a
 * given id exists. The turn's asker is checked before the right: another member's turn is the same 404 as a missing
 * one, with or without the right. The asker keeps the 403 when they have lost the right: they know the turn exists, and
 * the "missing right" signal stays with the person it is about.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { createConnectServer } from '../server.ts';
import type { PgDriver as StoreDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let owner: Principal;
let member: Principal;
let server: Server;
let base: string;
const MISSING = '00000000-0000-4000-8000-000000000000';

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
  ws = (await db.createWorkspace('listed')).workspace_id;
  owner = await seedPrincipal(db, 'owner@listed.example');
  member = await seedPrincipal(db, 'member@listed.example');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  server = createConnectServer({ env: { ...AUTHZ_ENV, ASK_TEST_WORKSPACES: ws }, store: driver as unknown as StoreDriver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 180_000);

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

let n = 0;
const start = async (who: Principal) => ((await (await fetch(`${base}/connect/ask/start`, {
  method: 'POST', headers: as(who),
  body: JSON.stringify({ ws, page: 'funnels', question: 'Why did checkout drop last week?', client_turn_id: `client-773-${++n}-abcdef` }),
})).json()) as { turn_id: string }).turn_id;
const answers = async (id: string, who: Principal) => {
  const steps = await fetch(`${base}/connect/ask/steps?turn_id=${id}`, { headers: as(who) });
  const cancel = await fetch(`${base}/connect/ask/cancel`, { method: 'POST', headers: as(who), body: JSON.stringify({ turn_id: id }) });
  return [steps.status, await steps.json(), cancel.status, await cancel.json()];
};
const rights = (who: Principal, r: string) =>
  driver.exec(`update workspace_members set rights = '${r}' where workspace_id = $1 and user_id = $2`, [ws, who.userId]);

describe('CVL-773: no existence signal on a turn id in your own workspace', () => {
  it('a member without ai_spend gets the same 404 for another member\'s turn as for a missing one', async () => {
    const owners = await start(owner);
    expect(await answers(owners, member)).toEqual(await answers(MISSING, member));
    expect(await answers(owners, member)).toEqual([404, { error: 'not_found' }, 404, { error: 'not_found' }]);
    // The refused cancel changed nothing.
    expect((await driver.query(`select run_state from ask_turns where id = $1`, [owners]))[0]).toEqual({ run_state: 'queued' });
  });

  it('the asker who has since lost ai_spend keeps the 403 on their own turn (they know it exists)', async () => {
    await rights(member, '{ai_spend}');
    const mine = await start(member);
    await rights(member, '{}');
    const steps = await fetch(`${base}/connect/ask/steps?turn_id=${mine}`, { headers: as(member) });
    expect(steps.status).toBe(403);
  });
});
