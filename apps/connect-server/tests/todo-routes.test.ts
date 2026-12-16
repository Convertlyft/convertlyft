import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { syncTodos } from '../../../packages/db/src/todos.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * CVL-388 S9: What to do's routes. A member reads; marking takes the `tasks` right (an owner here);
 * a stranger and an anonymous caller get nothing, and a refused mark writes nothing.
 */
let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
let stranger: Principal;
let id: string;

const get = (path: string, who?: Principal) => fetch(`${base}${path}`, { headers: as(who) });
const post = (body: unknown, headers: Record<string, string>) =>
  fetch(`${base}/connect/todos/mark`, { method: 'POST', headers, body: JSON.stringify(body) });
const status = async () => (await driver.query<{ status: string }>('select status from todos where id = $1', [id]))[0]!.status;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('todos', 'https://t.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  stranger = await seedPrincipal(db, 'stranger@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  await syncTodos(driver as never, ws, 'errors', [{ problemKey: 'error:x', area: 'errors', tag: 'fix', title: 'TypeError', ref: 'x', rank: 1 }]);
  id = (await driver.query<{ id: string }>('select id from todos where workspace_id = $1', [ws]))[0]!.id;
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

describe('GET /connect/todos', () => {
  it('a member reads the tab and one to-do; a stranger and an anonymous caller do not', async () => {
    const list = await get(`/connect/todos?ws=${ws}&tab=to_do`, member);
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({ tab: 'to_do', counts: { to_do: 1 }, checks_delayed: false, todos: [{ id, title: 'TypeError' }] });
    const one = await get(`/connect/todos?ws=${ws}&id=${id}`, member);
    expect(await one.json()).toMatchObject({ todo: { id, sources: [{ engine: 'errors' }] } });
    expect((await get(`/connect/todos?ws=${ws}`, stranger)).status).toBe(403);
    expect((await get(`/connect/todos?ws=${ws}`)).status).toBe(401);
    expect((await get(`/connect/todos?ws=${ws}&tab=archived`, member)).status).toBe(400);
  });
});

describe('GET /connect/todos/verdicts (CVL-846 S24)', () => {
  it('a member reads the verdict list; a stranger and an anonymous caller do not; a bad cursor is refused', async () => {
    const list = await get(`/connect/todos/verdicts?ws=${ws}`, member);
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ verdicts: [], next: null });
    expect((await get(`/connect/todos/verdicts?ws=${ws}`, stranger)).status).toBe(403);
    expect((await get(`/connect/todos/verdicts?ws=${ws}`)).status).toBe(401);
    const bad = await get(`/connect/todos/verdicts?ws=${ws}&after=nope`, member);
    expect([bad.status, await bad.json()]).toEqual([400, { error: 'bad_cursor' }]);
    // A cursor Postgres would refuse is refused first: 400, never a 500 (BL #2531 LOW 2).
    const odd = await get(`/connect/todos/verdicts?ws=${ws}&after=${Buffer.from('1|00000000-0000-4000-8000-000000000000').toString('base64url')}`, member);
    expect([odd.status, await odd.json()]).toEqual([400, { error: 'bad_cursor' }]);
  });
});

describe('POST /connect/todos/mark', () => {
  it('refused for an anonymous caller, a stranger and a view-only member, writing nothing; an owner marks', async () => {
    for (const [headers, code] of [[anonymous, 401], [as(stranger), 403], [as(member), 403]] as const) {
      expect((await post({ ws, id, mark: 'not_a_problem' }, headers)).status).toBe(code);
      expect(await status()).toBe('to_do');
    }
    const ok = await post({ ws, id, mark: 'later', snooze_days: 3 }, as(owner));
    expect(ok.status).toBe(200);
    // CVL-480 item 4: the same answer as the MCP door: the snooze end and the undo, from the to-do module.
    const body = (await ok.json()) as { snooze_until: string };
    expect(body).toMatchObject({ id, before: 'to_do', after: 'later', undo: 'to_do' });
    expect(Math.round((Date.parse(body.snooze_until) - Date.now()) / 86_400_000)).toBe(3);
    // A mark the to-do does not offer now (Later is offered only on an open one) is refused, and nothing changes.
    const again = await post({ ws, id, mark: 'not_a_problem' }, as(owner));
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'mark_not_offered', status: 'later', allowed: ['to_do'] });
    expect(await status()).toBe('later');
    expect((await post({ ws, id, mark: 'confirmed_fixed' }, as(owner))).status).toBe(400);
    // The gap item 4 names: a Confirmed fixed to-do cannot be put to Later from the dashboard.
    await driver.exec(`update todos set status = 'confirmed_fixed' where id = $1`, [id]);
    const closed = await post({ ws, id, mark: 'later' }, as(owner));
    expect([closed.status, await closed.json()]).toEqual([409, { error: 'mark_not_offered', status: 'confirmed_fixed', allowed: [] }]);
    expect(await status()).toBe('confirmed_fixed');
    expect((await post({ ws, id: '00000000-0000-4000-8000-000000000000', mark: 'later' }, as(owner))).status).toBe(404);
  });
});

// Review of #1616: a to-do that keeps changing under every write ends as mark_contended, which the door says plainly
// (a 503 the screen reads as "did not save, try again"), never as a 502 fault or as "not offered".
describe('POST /connect/todos/mark when the to-do keeps changing', () => {
  it('answers 503 mark_contended and changes nothing', async () => {
    await driver.exec(`update todos set status = 'to_do' where id = $1`, [id]);
    await driver.exec(`create or replace function test_todo_skip() returns trigger language plpgsql as $$ begin return null; end $$`);
    await driver.exec(`create trigger test_todo_skip before update on todos for each row execute function test_todo_skip()`);
    try {
      const res = await post({ ws, id, mark: 'later' }, as(owner));
      expect([res.status, await res.json()]).toEqual([503, { error: 'mark_contended' }]);
      expect(await status()).toBe('to_do');
    } finally {
      await driver.exec(`drop trigger if exists test_todo_skip on todos`);
      await driver.exec(`drop function if exists test_todo_skip()`);
    }
  });
});

describe('POST /connect/todos/add', () => {
  const add = (body: unknown, headers: Record<string, string>) =>
    fetch(`${base}/connect/todos/add`, { method: 'POST', headers, body: JSON.stringify(body) });
  const own = async () => (await driver.query<{ n: number }>(`select count(*)::int n from todos where workspace_id = $1 and problem_key like 'board:you:%'`, [ws]))[0]!.n;

  it('an owner adds a to-do of their own', async () => {
    const res = await add({ ws, title: '  Call the  courier ' }, as(owner));
    expect(res.status).toBe(200);
    const { todo } = (await res.json()) as { todo: Record<string, unknown> };
    expect(todo).toMatchObject({ title: 'Call the courier', area: 'tasks', status: 'to_do' });
    expect(String(todo.problem_key)).toMatch(/^board:you:/);
  });

  it('refused for an anonymous caller (401) and a view-only member (403), writing nothing', async () => {
    const before = await own();
    expect((await add({ ws, title: 'Sneaky' }, anonymous)).status).toBe(401);
    expect((await add({ ws, title: 'Sneaky' }, as(member))).status).toBe(403);
    expect((await add({ ws, title: 'Sneaky' }, as(stranger))).status).toBe(403);
    expect(await own()).toBe(before);
  });

  it('a missing, empty or too-long title is 400 bad_title', async () => {
    const before = await own();
    for (const title of [undefined, '', '   ', 'x'.repeat(301), 42]) {
      const res = await add({ ws, title }, as(owner));
      expect(res.status, String(title)).toBe(400);
      expect(await res.json()).toEqual({ error: 'bad_title' });
    }
    expect(await own()).toBe(before);
  });
});

describe('POST /connect/todos/add with a key (S9-3)', () => {
  it('the same key twice is one to-do', async () => {
    const add = (k: string) => fetch(`${base}/connect/todos/add`, { method: 'POST', headers: as(owner), body: JSON.stringify({ ws, title: 'Compress the hero image', key: k }) });
    const a = (await (await add('health:lcp:/')).json()) as { todo: { id: string; existed: boolean } };
    const b = (await (await add('health:lcp:/')).json()) as { todo: { id: string; existed: boolean } };
    expect(b.todo.id).toBe(a.todo.id);
    expect(b.todo.existed).toBe(true);
  });
});
