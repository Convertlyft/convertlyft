/**
 * CVL-664 follow-up (staging read, 8 Nov): Helpful / Not helpful answered 503 ask_off wherever Ask actually works,
 * because POST /connect/ask/manage sat behind The Chat's deployment switch (CVL_ASK_ENABLED, off in production) while
 * Ask itself answers to each site's own switch (askOnFor). Here the deployment switch is OFF, as in production:
 * - a site switched on per site takes a press on its finished runner answer, and its steps read gives it back;
 * - a site with Ask off still gets ask_off, and nothing is written;
 * - the rest of /manage (rename here) stays on The Chat's switch.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { createConnectServer } from '../server.ts';
import type { PgDriver as StoreDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';
import { askSiteFlag } from '../../../packages/db/src/ask-switch';
import { resetFlagReadersForTesting } from '../../../packages/db/src/runtime-flags';

let db: ConvertlyftDb;
let driver: PgDriver;
let server: Server;
let base: string;
let on: string;
let off: string;
let owner: Principal;
let onTurn: string;
let onConv: string;
let offTurn: string;

/** A finished runner answer (run_state done, status ready), asked by `who`. */
async function finishedTurn(ws: string, who: Principal): Promise<{ turn: string; conv: string }> {
  const [c] = await driver.query<{ id: string }>(`insert into ask_conversations (workspace_id, title) values ($1, 't') returning id`, [ws]);
  const [t] = await driver.query<{ id: string }>(
    `insert into ask_turns (conversation_id, workspace_id, position, question, status, run_state, member_id, answer)
     values ($1, $2, 0, 'q', 'ready', 'done', $3, 'An answer.') returning id`, [c!.id, ws, who.userId]);
  return { turn: t!.id, conv: c!.id };
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
  on = (await db.createWorkspace('on')).workspace_id;
  off = (await db.createWorkspace('off')).workspace_id;
  owner = await seedPrincipal(db, 'owner@feedback-664.example');
  await grant(db, on, owner, 'owner');
  await grant(db, off, owner, 'owner');
  await driver.query(`insert into runtime_flags (name, enabled) values ($1, true)`, [askSiteFlag(on)]);
  resetFlagReadersForTesting();
  ({ turn: onTurn, conv: onConv } = await finishedTurn(on, owner));
  ({ turn: offTurn } = await finishedTurn(off, owner));
  // The deployment switch is OFF (CVL_ASK_ENABLED unset), as in production.
  server = createConnectServer({ env: { ...AUTHZ_ENV }, store: driver as unknown as StoreDriver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 180_000);

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

const manage = (body: Record<string, unknown>) =>
  fetch(`${base}/connect/ask/manage`, { method: 'POST', headers: as(owner), body: JSON.stringify(body) });
const rowFor = async (turn: string) =>
  driver.query<{ helpful: boolean | null }>(`select helpful from ask_turn_feedback where turn_id = $1 and user_id = $2`, [turn, owner.userId]);
const stepsRead = async (turn: string) =>
  (await (await fetch(`${base}/connect/ask/steps?turn_id=${turn}&after_step=0`, { headers: as(owner) })).json()) as Record<string, unknown>;

describe('Helpful / Not helpful answers to the site\'s own Ask switch (deployment switch off)', () => {
  it('a site switched on takes the press on its finished answer, and the steps read gives the member\'s own value back', async () => {
    expect((await stepsRead(onTurn)).feedback).toBeNull();
    const res = await manage({ ws: on, action: 'feedback', id: onTurn, value: 1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ feedback: 1 });
    expect(await rowFor(onTurn)).toEqual([{ helpful: true }]);
    expect((await stepsRead(onTurn)).feedback).toBe(1);
    await manage({ ws: on, action: 'feedback', id: onTurn, value: -1 });
    expect((await stepsRead(onTurn)).feedback).toBe(-1);
  });

  it('a site with Ask off still gets ask_off, and nothing is written', async () => {
    const res = await manage({ ws: off, action: 'feedback', id: offTurn, value: 1 });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'ask_off' });
    expect(await rowFor(offTurn)).toEqual([]);
  });

  it('the rest of /manage stays on The Chat\'s switch: rename is ask_off even where Ask is on', async () => {
    const res = await manage({ ws: on, action: 'rename', id: onConv, title: 'renamed' });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'ask_off' });
  });
});
