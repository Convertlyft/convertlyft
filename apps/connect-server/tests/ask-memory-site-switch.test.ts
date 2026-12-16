/**
 * CVL-770 (Apply live, 4 Nov 12:56Z): a site on the PER-SITE Ask switch could have notes written by cvl_remember (an
 * Apply press) but its owner could neither list nor delete one: /connect/ask/memory sat behind the GLOBAL switch only
 * (ask-routes.ts) and answered 503 ask_off. Reading and deleting now take the role only (Orch, 4 Nov): what is stored
 * about a site is its owner's to see and remove, whatever wrote it and whether Ask is on. Writing an instruction (POST,
 * PATCH) shapes Ask, so it reads askOnFor, after the role check as the start route does: a caller who is not a member
 * learns nothing about the site's switch.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { createConnectServer } from '../server.ts';
import type { PgDriver as StoreDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';
import { askSiteFlag } from '../../../packages/db/src/ask-switch';
import { resetFlagReadersForTesting } from '../../../packages/db/src/runtime-flags';

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let owner: Principal;
let stranger: Principal;
let server: Server;
let base: string;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
  ws = (await db.createWorkspace('per-site ask')).workspace_id;
  const theirs = (await db.createWorkspace('someone else')).workspace_id;
  owner = await seedPrincipal(db, 'owner@site.example');
  stranger = await seedPrincipal(db, 'owner@else.example');
  await grant(db, ws, owner, 'owner');
  await grant(db, theirs, stranger, 'owner');
  // The global switch is off (CVL_ASK_ENABLED unset), as in production.
  server = createConnectServer({ env: { ...AUTHZ_ENV }, store: driver as unknown as StoreDriver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 180_000);

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

const setSite = async (enabled: boolean) => {
  await driver.query(`insert into runtime_flags (name, enabled) values ($1, $2) on conflict (name) do update set enabled = excluded.enabled`, [askSiteFlag(ws), enabled]);
  resetFlagReadersForTesting();
};
const memory = (headers: Record<string, string>, method = 'GET', id?: string) =>
  fetch(`${base}/connect/ask/memory?ws=${ws}${id ? `&id=${id}` : ''}`, { method, headers });
const note = async () =>
  (await driver.query<{ id: string }>(`insert into agent_memory (workspace_id, kind, statement) values ($1, 'decision', 'A note from a press.') returning id`, [ws]))[0]!.id;

describe('what Ask remembers, on a site switched on by itself', () => {
  it('switched on: the owner lists the notes and deletes one, and it stays gone', async () => {
    await setSite(true);
    const id = await note();
    const listed = await memory(as(owner));
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { notes: Array<{ id: string }> }).notes.map((n) => n.id)).toContain(id);
    const del = await memory(as(owner), 'DELETE', id);
    expect(del.status).toBe(200);
    expect(await del.json()).toEqual({ deleted: 1 });
    expect(((await (await memory(as(owner))).json()) as { notes: Array<{ id: string }> }).notes.map((n) => n.id)).not.toContain(id);
  });

  it('switched off: the owner still lists the notes and deletes one, whatever wrote it', async () => {
    await setSite(true);
    const id = await note();
    await setSite(false);
    const listed = await memory(as(owner));
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { notes: Array<{ id: string }> }).notes.map((n) => n.id)).toContain(id);
    const del = await memory(as(owner), 'DELETE', id);
    expect(del.status).toBe(200);
    expect(await del.json()).toEqual({ deleted: 1 });
    expect((await driver.query(`select 1 from agent_memory where id = $1`, [id])).length).toBe(0);
  });

  it('an instruction is written only where Ask is on for the site: off is ask_off and writes nothing', async () => {
    const instruction = (statement: string) =>
      fetch(`${base}/connect/ask/memory?ws=${ws}`, { method: 'POST', headers: as(owner), body: JSON.stringify({ kind: 'preference', statement }) });
    const kept = async (statement: string) =>
      (await driver.query(`select 1 from agent_memory where workspace_id = $1 and statement = $2`, [ws, statement])).length;
    await setSite(false);
    const off = await instruction('Plain answers, please (off).');
    expect(off.status).toBe(503);
    expect(await off.json()).toEqual({ error: 'ask_off' });
    expect(await kept('Plain answers, please (off).')).toBe(0);
    await setSite(true);
    expect((await instruction('Plain answers, please (on).')).status).toBe(200);
    expect(await kept('Plain answers, please (on).')).toBe(1);
  });

  // Review of #2269 (Ask Builder): PATCH shares POST's branch; pinned on its own so a split condition cannot drop it.
  it('an instruction is edited only where Ask is on for the site: off is ask_off and the words stay', async () => {
    await setSite(true);
    const made = await fetch(`${base}/connect/ask/memory?ws=${ws}`, { method: 'POST', headers: as(owner), body: JSON.stringify({ kind: 'preference', statement: 'Before the edit.' }) });
    const { id } = (await made.json()) as { id: string };
    await setSite(false);
    const off = await fetch(`${base}/connect/ask/memory?ws=${ws}`, { method: 'PATCH', headers: as(owner), body: JSON.stringify({ id, kind: 'preference', statement: 'After the edit.' }) });
    expect(off.status).toBe(503);
    expect(await off.json()).toEqual({ error: 'ask_off' });
    expect((await driver.query<{ statement: string }>(`select statement from agent_memory where id = $1`, [id]))[0]!.statement).toBe('Before the edit.');
  });

  it('the role check comes first: no cookie is 401 and a stranger is refused, whichever way the switch is', async () => {
    for (const on of [true, false]) {
      await setSite(on);
      expect((await memory(anonymous)).status, `anonymous, on=${on}`).toBe(401);
      const theirs = await memory(as(stranger));
      expect(theirs.status, `stranger, on=${on}`).not.toBe(200);
      expect(theirs.status, `stranger, on=${on}`).not.toBe(503);
    }
  });
});
