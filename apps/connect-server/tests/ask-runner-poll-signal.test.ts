/**
 * CVL-644 review 2 (#2): a poll for a turn the caller cannot see answers 404 WITHOUT asking requireRole, so it never
 * counts toward the `authz.cross_workspace_refused` security signal (it pages at 20 in 15 minutes, and a pane polls
 * every few seconds). The seat is read from the caller's own workspace list (MemberWorkspaces) first; requireRole
 * runs only for a workspace the caller sits on, to answer a missing right with 403.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type http from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const signals = vi.hoisted(() => [] as string[]);
vi.mock('../../../packages/db/src/server-errors.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../packages/db/src/server-errors.ts')>();
  return { ...real, captureSignalThrottled: (_service: string, signal: string) => { signals.push(signal); } };
});

import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { createConnectServer } from '../server.ts';
import type { PgDriver as StoreDriver } from '../lib/connections-store.ts';
import { handleAskRunnerRoute, type AskRunnerDeps } from '../lib/ask-runner-routes.ts';
import { enqueueTurn } from '../../../packages/db/src/ask-runner';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let other: string;
let owner: Principal;
let stranger: Principal;
let server: Server;
let base: string;
let turn: string;
let chatTurn: string;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
  ws = (await db.createWorkspace('mine')).workspace_id;
  other = (await db.createWorkspace('theirs')).workspace_id;
  owner = await seedPrincipal(db, 'owner@mine.example');
  stranger = await seedPrincipal(db, 'owner@theirs.example');
  await grant(db, ws, owner, 'owner');
  await grant(db, other, stranger, 'owner');
  turn = (await enqueueTurn(driver, { workspaceId: ws, memberId: owner.userId, page: 'live', question: 'q', clientTurnId: 'client-poll-1', title: 'q' })).turnId;
  const [conv] = await driver.query<{ id: string }>(`insert into ask_conversations (workspace_id, title) values ($1, 'chat') returning id`, [ws]);
  chatTurn = (await driver.query<{ id: string }>(
    `insert into ask_turns (conversation_id, workspace_id, position, question) values ($1, $2, 0, 'hi') returning id`, [conv!.id, ws]))[0]!.id;
  server = createConnectServer({ env: { ...AUTHZ_ENV, ASK_TEST_WORKSPACES: ws }, store: driver as unknown as StoreDriver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 180_000);
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});
beforeEach(() => {
  signals.length = 0;
});

const MISSING = '00000000-0000-4000-8000-000000000000';

// Owner decision 1 (2026-11-01): the pane asks GET /connect/ask/on on every load; for a workspace the caller has no
// seat on it answers { on: false } from the caller's own list, never through requireRole, so no load pages security.
describe('GET /connect/ask/on never reaches requireRole for another workspace', () => {
  it('a stranger reading another site: { on: false }, and no cross-workspace signal', async () => {
    const res = await fetch(`${base}/connect/ask/on?ws=${ws}`, { headers: as(stranger) });
    expect([res.status, await res.json()]).toEqual([200, { on: false }]);
    expect(signals.filter((s) => s === 'authz.cross_workspace_refused')).toEqual([]);
  });
});

describe('a 404 poll never reaches requireRole', () => {
  it('another workspace’s turn, a missing turn and a Chat turn: 404, and no cross-workspace signal', async () => {
    for (const [who, id] of [[stranger, turn], [stranger, MISSING], [owner, MISSING], [owner, chatTurn]] as const) {
      const steps = await fetch(`${base}/connect/ask/steps?turn_id=${id}`, { headers: as(who) });
      expect(steps.status).toBe(404);
      const cancel = await fetch(`${base}/connect/ask/cancel`, { method: 'POST', headers: as(who), body: JSON.stringify({ turn_id: id }) });
      expect(cancel.status).toBe(404);
    }
    expect(signals.filter((s) => s === 'authz.cross_workspace_refused')).toEqual([]);
  });

  it('control: the same spy does see the signal when requireRole refuses a stranger (start on another workspace)', async () => {
    const res = await fetch(`${base}/connect/ask/start`, {
      method: 'POST', headers: as(stranger), body: JSON.stringify({ ws, page: 'live', question: 'q', client_turn_id: 'client-poll-2' }),
    });
    expect(res.status).toBe(403);
    expect(signals).toContain('authz.cross_workspace_refused');
  });

  it('called directly: not signed in is 401 and a non-member is 404, both without requireRole; a seat then asks it', async () => {
    const requireRole = vi.fn(async () => ({ ok: false as const, status: 403 as const, error: 'the ai_spend right is required' }));
    const call = async (member: { ok: true; workspaceIds: string[] } | { ok: false }) => {
      const out: { status?: number; body?: unknown } = {};
      const res = {
        writeHead: (s: number) => { out.status = s; return res; },
        end: (b: string) => { out.body = JSON.parse(b); },
      } as unknown as http.ServerResponse;
      const deps = {
        env: {}, store: driver, readJson: async () => null, workspaceFrom: () => null, requireRole,
        memberWorkspaces: async () => (member.ok
          // CVL-773: the caller is the turn's asker, so on its own workspace the seat reaches requireRole (a non-asker is a
          // 404 before it, ask-runner-turn-seat-773.test.ts).
          ? { ok: true as const, account: { userId: owner.userId, email: 'e', name: null, provider: 'google' }, workspaceIds: member.workspaceIds }
          : { ok: false as const, status: 401 as const, error: 'authentication required' }),
      } as unknown as AskRunnerDeps;
      const req = { method: 'GET', headers: {} } as http.IncomingMessage;
      await handleAskRunnerRoute(req, res, new URL(`http://x/connect/ask/steps?turn_id=${turn}`), deps);
      return out;
    };
    expect(await call({ ok: false })).toEqual({ status: 401, body: { error: 'authentication required' } });
    expect(await call({ ok: true, workspaceIds: [other] })).toEqual({ status: 404, body: { error: 'not_found' } });
    expect(requireRole).not.toHaveBeenCalled();
    expect(await call({ ok: true, workspaceIds: [ws] })).toEqual({ status: 403, body: { error: 'the ai_spend right is required' } });
    expect(requireRole).toHaveBeenCalledTimes(1);
    expect(requireRole).toHaveBeenCalledWith(expect.anything(), ws, 'ai_spend');
  });
});

/**
 * CVL-770 S24 (#2161's review, M1 and the note; owner 4 Nov: Apply "this week, ours only"). Start had no cross-site
 * check: a sibling subdomain could POST text/plain and plant a question that makes cards on a press-on site. Start is
 * now refused cross-site as Apply, close and Stop are (crossSite, Rev 2 M5), and a refused start or Stop raises a
 * security signal (M8), as a refused press does. Production's wrapper also checks the Origin; this is the delegate's own.
 */
describe('cross-site start and Stop: refused, nothing queued, and a security signal (#2161 M1 + note)', () => {
  const start = (headers: Record<string, string>, id: string) => fetch(`${base}/connect/ask/start`, {
    method: 'POST', headers: { ...as(owner), ...headers }, body: JSON.stringify({ ws, page: 'live', question: 'planted', client_turn_id: id }),
  });
  const turns = async () => (await driver.query<{ n: number }>(`select count(*)::int as n from ask_turns where workspace_id = $1`, [ws]))[0]!.n;

  it.each([
    ['a text/plain body', { 'content-type': 'text/plain' }],
    ['Sec-Fetch-Site: same-site (a sibling subdomain)', { 'sec-fetch-site': 'same-site' }],
    ['Sec-Fetch-Site: cross-site', { 'sec-fetch-site': 'cross-site' }],
  ])('start: 403 cross_site for %s, no turn queued, and ask.start_refused', async (_why, headers) => {
    const before = await turns();
    const res = await start(headers, `client-xs-${Math.random().toString(36).slice(2, 10)}`);
    expect([res.status, await res.json()]).toEqual([403, { error: 'cross_site' }]);
    expect(await turns()).toBe(before);
    expect(signals).toContain('ask.start_refused');
  });

  it('control: the same start from the app itself is queued', async () => {
    const res = await start({}, 'client-xs-same-origin');
    expect(res.status).toBe(201);
    expect(signals).not.toContain('ask.start_refused');
  });

  it('Stop refused cross-site raises ask.stop_refused, as a refused press does', async () => {
    const res = await fetch(`${base}/connect/ask/cancel`, {
      method: 'POST', headers: { ...as(owner), 'sec-fetch-site': 'same-site' }, body: JSON.stringify({ turn_id: turn }),
    });
    expect([res.status, await res.json()]).toEqual([403, { error: 'cross_site' }]);
    expect(signals).toContain('ask.stop_refused');
  });
});
