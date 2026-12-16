/**
 * CVL-667 (Ask S14, epic CVL-636): conversations. Carry-on first, because the K runner arm depends on it:
 * POST /connect/ask/start takes an optional `conversation_id` (the caller's own conversation on that workspace) and
 * always answers with `conversation_id` beside `turn_id` and `status`. A conversation that is not the caller's, is on
 * another workspace, was deleted, or does not exist answers the same 404 (no oracle). The new turn carries a SHORT
 * summary of the earlier turns forward, never the whole conversation, and an untrusted conversation stays untrusted.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { createConnectServer } from '../server.ts';
import type { PgDriver as StoreDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';
import { CARRY_MAX_CHARS, CARRY_TURNS, carrySummary } from '../../../packages/db/src/ask-conversations';
import { startState } from '../lib/ask-loop.ts';

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let otherWs: string;
let owner: Principal;
let member: Principal;
let stranger: Principal;
const servers: Server[] = [];
let base: string;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
  ws = (await db.createWorkspace('s14')).workspace_id;
  otherWs = (await db.createWorkspace('s14-other')).workspace_id;
  owner = await seedPrincipal(db, 'owner@s14.example');
  member = await seedPrincipal(db, 'member@s14.example');
  stranger = await seedPrincipal(db, 'owner@s14-other.example');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  await grant(db, otherWs, stranger, 'owner');
  // A member who may spend on Ask, so their own conversation exists to be refused to the owner.
  await driver.exec(`update workspace_members set rights = $2 where user_id = $1`, [member.userId, ['ai_spend']]);
  const server = createConnectServer({ env: { ...AUTHZ_ENV, ASK_TEST_WORKSPACES: `${ws},${otherWs}` }, store: driver as unknown as StoreDriver });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 180_000);

afterAll(async () => {
  for (const s of servers) await new Promise((resolve) => s.close(resolve));
  await db.close();
});

// Each case starts from fresh start limits (S2's own tests hold those): no spent quota, no question still open.
beforeEach(async () => {
  await driver.query(`delete from api_quota`);
  await driver.query(`update ask_turns set run_state = 'done', status = 'ready' where run_state in ('queued', 'running')`);
});

let n = 0;
const start = async (who: Principal, body: Record<string, unknown>) => {
  const res = await fetch(`${base}/connect/ask/start`, {
    method: 'POST', headers: as(who),
    body: JSON.stringify({ ws, page: 'home', question: 'How many visits did we get yesterday?', client_turn_id: `s14-turn-${++n}-abcdef`, ...body }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const turnRow = async (turnId: unknown) =>
  (await driver.query<{ conversation_id: string; position: number }>(`select conversation_id, position from ask_turns where id = $1`, [turnId]))[0]!;
const firstInput = async (turnId: unknown) =>
  (await driver.query<{ input: Record<string, unknown> }>(`select input from ask_steps where turn_id = $1 and step_no = 1`, [turnId]))[0]!.input;
/** As the worker leaves a finished turn: its answer on the turn row, and (`untrusted`) the mark ask_mark_turn_untrusted sets. */
const finish = async (turnId: unknown, answer: string, untrusted = false) => {
  await driver.query(`update ask_turns set run_state = 'done', status = 'ready', answer = $2 where id = $1`, [turnId, answer]);
  if (untrusted) await driver.query(`update ask_turns set untrusted = true where id = $1`, [turnId]);
};
const turnUntrusted = async (turnId: unknown) =>
  (await driver.query<{ untrusted: boolean | null }>(`select untrusted from ask_turns where id = $1`, [turnId]))[0]!.untrusted;
const turnsIn = async () => (await driver.query<{ n: number }>(`select count(*)::int as n from ask_turns where workspace_id = $1`, [ws]))[0]!.n;

describe('start answers with the conversation (S14)', () => {
  it('a new question opens a conversation and says which: { turn_id, status, conversation_id }', async () => {
    const r = await start(owner, {});
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ turn_id: expect.stringMatching(UUID), status: 'queued', conversation_id: expect.stringMatching(UUID) });
    const row = await turnRow(r.body.turn_id);
    expect(row).toEqual({ conversation_id: r.body.conversation_id, position: 0 });
  });

  it('a retried start returns the same turn and the same conversation, and writes nothing', async () => {
    const client = `s14-retry-${++n}-abcdef`;
    const first = await start(owner, { client_turn_id: client });
    const before = await turnsIn();
    const again = await start(owner, { client_turn_id: client });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ turn_id: first.body.turn_id, status: 'queued', conversation_id: first.body.conversation_id });
    expect(await turnsIn()).toBe(before);
  });
});

describe('carry on in the caller\'s own conversation (S14)', () => {
  it('the follow-up joins the conversation at the next place, and the conversation moves to the top of the list', async () => {
    const a = await start(owner, {});
    await finish(a.body.turn_id, 'There were 1,204 visits yesterday.');
    await driver.query(`update ask_conversations set updated_at = now() - interval '1 day' where id = $1`, [a.body.conversation_id]);
    const b = await start(owner, { question: 'and why?', conversation_id: a.body.conversation_id });
    expect(b.status).toBe(201);
    expect(b.body).toEqual({ turn_id: expect.stringMatching(UUID), status: 'queued', conversation_id: a.body.conversation_id });
    expect(await turnRow(b.body.turn_id)).toEqual({ conversation_id: a.body.conversation_id, position: 1 });
    const [conv] = await driver.query<{ fresh: boolean; title: string }>(
      `select updated_at > now() - interval '1 minute' as fresh, title from ask_conversations where id = $1`, [a.body.conversation_id]);
    expect(conv).toEqual({ fresh: true, title: 'How many visits did we get yesterday?' });
  });

  it('the new turn carries a short summary of the earlier question and answer forward, not the conversation itself', async () => {
    const a = await start(owner, {});
    await finish(a.body.turn_id, 'There were 1,204 visits yesterday.');
    const b = await start(owner, { question: 'and why?', conversation_id: a.body.conversation_id });
    const input = await firstInput(b.body.turn_id);
    expect(input.question).toBe('and why?');
    expect(input.earlier).toContain('How many visits did we get yesterday?');
    expect(input.earlier).toContain('There were 1,204 visits yesterday.');
    expect(input.untrusted).toBe(false);
    // The loop reads it: the earlier summary goes in ahead of the question, as data, and the question stays the question.
    const state = startState(input);
    expect(state.question).toBe('and why?');
    expect(state.messages.map((m) => m.content)).toEqual([input.earlier, 'and why?']);
    expect(state.untrusted).toBe(false);
  });

  it('a first question carries nothing', async () => {
    const a = await start(owner, {});
    const input = await firstInput(a.body.turn_id);
    expect(input).toEqual({ question: 'How many visits did we get yesterday?', page: 'home' });
    expect(startState(input).messages).toEqual([{ role: 'user', content: 'How many visits did we get yesterday?' }]);
  });

  it('a conversation that read untrusted text stays untrusted: the next turn starts marked, row and state (story 4)', async () => {
    const a = await start(owner, {});
    await finish(a.body.turn_id, 'The page title says so.', true);
    const b = await start(owner, { question: 'and why?', conversation_id: a.body.conversation_id });
    // The row: what each step's authority (ask_step_authority, 0534) and Ask's door read as the conversation's mark.
    expect(await turnUntrusted(b.body.turn_id)).toBe(true);
    const input = await firstInput(b.body.turn_id);
    expect(input.untrusted).toBe(true);
    expect(startState(input).untrusted).toBe(true);
    // A clean conversation leaves the new turn unmarked.
    const c = await start(owner, {});
    await finish(c.body.turn_id, 'There were 1,204 visits yesterday.');
    const d = await start(owner, { question: 'and why?', conversation_id: c.body.conversation_id });
    expect(await turnUntrusted(d.body.turn_id)).not.toBe(true);
  });
});

describe('no oracle: every conversation the caller cannot carry on answers the same (S14)', () => {
  it('another member\'s, another workspace\'s, a deleted one and an unknown id: one 404, nothing written', async () => {
    const mine = await start(owner, {});
    const theirs = await start(member, {});
    const elsewhere = await start(stranger, { ws: otherWs });
    const gone = await start(owner, {});
    // Every setup start opened its conversation, so no id below is missing (an absent id would start a new one).
    expect([mine, theirs, elsewhere, gone].map((r) => r.status)).toEqual([201, 201, 201, 201]);
    await driver.query(`update ask_conversations set archived = true where id = $1`, [gone.body.conversation_id]);
    const before = await turnsIn();
    const tries = [theirs.body.conversation_id, elsewhere.body.conversation_id, gone.body.conversation_id, '00000000-0000-4000-8000-000000000000'];
    for (const id of tries) {
      const r = await start(owner, { conversation_id: id });
      expect({ id, status: r.status, body: r.body }).toEqual({ id, status: 404, body: { error: 'not_found' } });
    }
    expect(await turnsIn()).toBe(before);
    // The owner's own still carries on.
    expect((await start(owner, { conversation_id: mine.body.conversation_id })).status).toBe(201);
  });

  it('review-2085 hardening 2: another member reusing a client id gets neither the turn nor its conversation', async () => {
    const client = `s14-shared-route-${++n}-abcdef`;
    const mine = await start(owner, { client_turn_id: client });
    expect(mine.status).toBe(201);
    const theirs = await start(member, { client_turn_id: client });
    expect(theirs).toEqual({ status: 400, body: { error: 'bad_client_turn_id' } });
    // The owner's own retry still answers with the turn and its conversation.
    expect(await start(owner, { client_turn_id: client })).toEqual({ status: 200, body: mine.body });
  });

  it('a malformed id is a bad request, before anything is read', async () => {
    for (const id of ['nope', 42, '']) {
      const r = await start(owner, { conversation_id: id });
      expect(r).toEqual({ status: 400, body: { error: 'bad_conversation' } });
    }
  });
});

describe('the carried summary is short (S14 AC)', () => {
  const turn = (i: number, answer = `Answer ${i} `.repeat(80)) =>
    ({ position: i, question: `Question ${i} `.repeat(40), answer, asked_on: '2026-11-02' });

  it('only the last few turns, each clipped, and never longer than the cap', () => {
    const many = Array.from({ length: 12 }, (_, i) => turn(i));
    const s = carrySummary(many);
    expect(s.length).toBeLessThanOrEqual(CARRY_MAX_CHARS);
    expect(s).not.toContain('Question 0 ');
    expect(s).toContain(`Question ${12 - CARRY_TURNS} `);
    expect(s).toContain('Question 11 ');
    // Dated, and framed as data whose figures are not readings.
    expect(s).toContain('2026-11-02');
    // CHANGED by CVL-770 (ask-time-1104, cut #1, 4 Nov): "readings" → "figures", GLOSSARY's word; the model echoed ours (9 of 10 rewrites).
    expect(s).toMatch(/No figure here can be cited/);
  });

  it('a turn with no answer yet carries its question only', () => {
    const s = carrySummary([{ position: 0, question: 'How many visits?', answer: '', asked_on: '2026-11-02' }]);
    expect(s).toContain('How many visits?');
    expect(s).toMatch(/no answer/i);
  });

  it('nothing earlier, nothing carried', () => {
    expect(carrySummary([])).toBe('');
  });
});

// ── Past conversations: list and search, read one, rename, delete (S14 AC). The caller's own only; anything else is the
// same 404 as an unknown id. Delete hides a conversation from its owner; its turns and their spend stay (G7).
const call = async (who: Principal | undefined, method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, { method, headers: as(who), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const list = (who: Principal, q = '') => call(who, 'GET', `/connect/ask/conversations?ws=${ws}${q ? `&q=${encodeURIComponent(q)}` : ''}`);
const read = (who: Principal, id: unknown) => call(who, 'GET', `/connect/ask/conversation?ws=${ws}&id=${id}`);

describe('Past conversations (S14)', () => {
  it('lists the caller\'s own, most recent first, never another member\'s, and searches titles and questions', async () => {
    const older = await start(owner, { question: 'Which pages lose people at checkout?' });
    await finish(older.body.turn_id, 'The shipping page loses most.');
    const newer = await start(owner, { question: 'How did Google do last week?' });
    await finish(newer.body.turn_id, 'Google sent fewer visits.');
    await start(owner, { question: 'and the week before?', conversation_id: older.body.conversation_id }); // moves it up
    const theirs = await start(member, { question: 'Member-only question about checkout' });
    const r = await list(owner);
    expect(r.status).toBe(200);
    const ids = (r.body.conversations as Array<{ id: string }>).map((c) => c.id);
    expect(ids.indexOf(older.body.conversation_id as string)).toBeLessThan(ids.indexOf(newer.body.conversation_id as string));
    expect(ids).not.toContain(theirs.body.conversation_id);
    expect(r.body.conversations.find((c: { id: string }) => c.id === older.body.conversation_id))
      .toEqual({ id: older.body.conversation_id, title: 'Which pages lose people at checkout?', turns: 2, created_at: expect.any(String), updated_at: expect.any(String) });
    // Search: a title, and a question asked later in the conversation.
    expect((await list(owner, 'checkout')).body.conversations.map((c: { id: string }) => c.id)).toEqual([older.body.conversation_id]);
    expect((await list(owner, 'week before')).body.conversations.map((c: { id: string }) => c.id)).toEqual([older.body.conversation_id]);
    // A LIKE wildcard is a character to find, not a pattern.
    expect((await list(owner, '%')).body.conversations).toEqual([]);
  });

  it('reopens one: every question with its answer as written, in order, each dated', async () => {
    const a = await start(owner, { question: 'How many visits did we get yesterday?' });
    await finish(a.body.turn_id, 'There were 1,204 visits yesterday.');
    const b = await start(owner, { question: 'and why?', conversation_id: a.body.conversation_id });
    const r = await read(owner, a.body.conversation_id);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      id: a.body.conversation_id,
      title: 'How many visits did we get yesterday?',
      turns: [
        { turn_id: a.body.turn_id, question: 'How many visits did we get yesterday?', answer: 'There were 1,204 visits yesterday.', status: 'done', asked_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/) },
        { turn_id: b.body.turn_id, question: 'and why?', answer: null, status: 'queued', asked_at: expect.stringMatching(/Z$/) },
      ],
    });
  });

  it('renames: the owner\'s own, clipped like an auto title; a blank title is refused', async () => {
    const a = await start(owner, {});
    const ok = await call(owner, 'POST', '/connect/ask/conversation', { ws, id: a.body.conversation_id, title: '  Visits, yesterday  ' });
    expect(ok).toEqual({ status: 200, body: { id: a.body.conversation_id, title: 'Visits, yesterday' } });
    expect((await read(owner, a.body.conversation_id)).body.title).toBe('Visits, yesterday');
    expect(await call(owner, 'POST', '/connect/ask/conversation', { ws, id: a.body.conversation_id, title: '   ' })).toEqual({ status: 400, body: { error: 'bad_title' } });
  });

  it('deletes: gone from the list, from reopening and from carrying on; its turns and spend stay', async () => {
    const a = await start(owner, {});
    expect(await call(owner, 'DELETE', `/connect/ask/conversation?ws=${ws}&id=${a.body.conversation_id}`)).toEqual({ status: 200, body: { id: a.body.conversation_id, deleted: true } });
    expect((await list(owner)).body.conversations.map((c: { id: string }) => c.id)).not.toContain(a.body.conversation_id);
    expect(await read(owner, a.body.conversation_id)).toEqual({ status: 404, body: { error: 'not_found' } });
    expect((await start(owner, { conversation_id: a.body.conversation_id })).status).toBe(404);
    expect((await driver.query(`select 1 from ask_turns where id = $1`, [a.body.turn_id])).length).toBe(1);
  });

  it('no oracle: another member\'s, another workspace\'s and an unknown id answer alike on read, rename and delete', async () => {
    const theirs = await start(member, {});
    const elsewhere = await start(stranger, { ws: otherWs });
    expect([theirs.status, elsewhere.status]).toEqual([201, 201]);
    for (const id of [theirs.body.conversation_id, elsewhere.body.conversation_id, '00000000-0000-4000-8000-000000000000']) {
      expect(await read(owner, id)).toEqual({ status: 404, body: { error: 'not_found' } });
      expect(await call(owner, 'POST', '/connect/ask/conversation', { ws, id, title: 'Mine now' })).toEqual({ status: 404, body: { error: 'not_found' } });
      expect(await call(owner, 'DELETE', `/connect/ask/conversation?ws=${ws}&id=${id}`)).toEqual({ status: 404, body: { error: 'not_found' } });
    }
    const [row] = await driver.query<{ title: string; archived: boolean }>(`select title, archived from ask_conversations where id = $1`, [theirs.body.conversation_id]);
    expect(row).toEqual({ title: 'How many visits did we get yesterday?', archived: false });
    expect(await read(owner, 'nope')).toEqual({ status: 400, body: { error: 'bad_conversation' } });
  });

  it('signed out is 401 on every conversation route', async () => {
    expect((await call(undefined, 'GET', `/connect/ask/conversations?ws=${ws}`)).status).toBe(401);
    expect((await call(undefined, 'GET', `/connect/ask/conversation?ws=${ws}&id=00000000-0000-4000-8000-000000000000`)).status).toBe(401);
  });
});
