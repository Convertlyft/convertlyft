import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { JWT_SECRET, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * CVL-317. The two writes the "What to do" card and the Tasks board now make,
 * over a REAL migrated schema (pglite) so schema drift breaks a committed test
 * instead of the owner's board.
 *
 *   POST /connect/insights/mark   dismiss / done / undo, via markInsight
 *   GET  /connect/board           the tickets, from board_items not a browser
 *   POST /connect/board           raise or update a ticket
 *   POST /connect/board/status    move it, archive it, restore it
 *
 * Every one of these sits behind the role gate, and the gate is asserted
 * here rather than assumed: this service can write to the production database.
 *
 * SINCE PHASE 2 they also sit behind the ROLE gate, so every request in this
 * file carries the workspace owner's `__Host-cvl_account` cookie as well as the shared
 * secret. That is not decoration: the secret proves somebody holds the secret
 * and the cookie proves who they are, and a board route needs both. What each
 * refusal is worth on its own is `board-authz.test.ts`; this file is about what
 * the board DOES, for somebody entitled to do it.
 *
 * The /connect/ prefix is asserted too. staging/vercel.json rewrites only three
 * prefixes to this service, and a bare path answers locally while 404ing in
 * staging — the worst kind of bug to discover after a deploy.
 */

const ENV = {
  CONNECT_STATE_SECRET: 'state-secret',
  PREVIEW_BASE_URL: 'http://localhost:3000',
  SUPABASE_JWT_SECRET: JWT_SECRET,
};

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let otherWs: string;
let server: Server;
let base: string;
/** Owner of BOTH workspaces — this file writes to `otherWs` to prove tenancy. */
let owner: Principal;

// `cookie` is filled in by `beforeAll`, once the account it names exists. A
// mutation rather than a rebuild, so the `= authed` default parameter below
// keeps pointing at the same object.
const authed: Record<string, string> = {
  'content-type': 'application/json',
};
const post = (path: string, body: unknown, headers: Record<string, string> = authed) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
const get = (path: string, headers: Record<string, string> = authed) => fetch(`${base}${path}`, { headers });

const KEY = 'friction:rage:/pricing';

/**
 * `Response.json()` is `unknown`, and nothing here typechecked until this app
 * was added to the gate. Every assertion below is about a shape this file just
 * posted, so the cast is named ONCE rather than at twenty call sites.
 */
// Deliberately loose: a board row here is whatever the API returned, and the
// assertions below are the specification of its shape. There is no lint gate
// in this repo (`npm run typecheck` is the gate), so this stays readable
// rather than re-declaring the server's projection a second time.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const readJson = async <T>(res: Response): Promise<T> => (await res.json()) as T;
/** The board, as the API returns it. */
const board = async (query = `ws=${ws}`): Promise<Row[]> =>
  (await readJson<{ items: Row[] }>(await get(`/connect/board?${query}`))).items;


const seedInsight = (stableKey = KEY, status = 'open') =>
  driver.exec(
    `insert into insights (workspace_id, rule_id, stable_key, subject_kind, subject, surface,
        severity, title, body, status)
     values ($1, 'friction.rage', $2, 'page', '/pricing', 'friction', 'warn',
        'Rage clicks on /pricing', 'People clicked the same spot repeatedly.', $3)`,
    [ws, stableKey, status],
  );

const statusOf = async (stableKey = KEY) =>
  (await driver.query<{ status: string }>(
    'select status from insights where workspace_id = $1 and stable_key = $2',
    [ws, stableKey],
  ))[0]?.status;

const ticket = (over: Record<string, unknown> = {}) => ({
  ws,
  source: 'insight',
  ref: KEY,
  stableKey: KEY,
  title: 'Fix the rage clicks on /pricing',
  body: 'People clicked the same spot repeatedly.',
  severity: 'warn',
  path: '/pricing',
  detail: [{ name: 'Rage clicks', value: 41 }],
  metric: { name: 'friction.rage', value: 41 },
  context: 'the week of 16 Aug',
  ...over,
});

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = (db as unknown as { driver: PgDriver }).driver;
  ws = (await db.createWorkspace('board test', 'https://site.example')).workspace_id;
  otherWs = (await db.createWorkspace('somebody else', 'https://other.example')).workspace_id;
  owner = await seedPrincipal(db, 'board-owner@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, otherWs, owner, 'owner');
  authed.cookie = owner.cookie;
  server = createConnectServer({ env: ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  await driver.exec('delete from board_items');
  await driver.exec('delete from insights');
  await driver.exec('delete from insight_rule_stats');
});

describe('the role gate covers every new write', () => {
  const unauthed = { 'content-type': 'application/json' };

  it('refuses POST /insights/mark with no __Host-cvl_account cookie', async () => {
    expect((await post('/connect/insights/mark', { ws, stableKey: KEY, status: 'ignored' }, unauthed)).status).toBe(401);
  });

  it('refuses the board routes with no __Host-cvl_account cookie', async () => {
    expect((await get('/connect/board?ws=' + ws, {})).status).toBe(401);
    expect((await post('/connect/board', ticket(), unauthed)).status).toBe(401);
    expect((await post('/connect/board/status', { ws, source: 'insight', ref: KEY, status: 'completed' }, unauthed)).status)
      .toBe(401);
  });

  it('leaves nothing behind when it refuses', async () => {
    await seedInsight();
    await post('/connect/insights/mark', { ws, stableKey: KEY, status: 'ignored' }, unauthed);
    expect(await statusOf()).toBe('open');
  });
});

describe('POST /insights/mark', () => {
  it('dismisses a finding', async () => {
    await seedInsight();
    const res = await post('/connect/insights/mark', { ws, stableKey: KEY, status: 'ignored' });
    expect(res.status).toBe(200);
    expect(await readJson<Row>(res)).toEqual({ stableKey: KEY, status: 'ignored' });
    expect(await statusOf()).toBe('ignored');
  });

  it('completes a finding', async () => {
    await seedInsight();
    await post('/connect/insights/mark', { ws, stableKey: KEY, status: 'acted' });
    expect(await statusOf()).toBe('acted');
  });

  it('puts a dismissed finding back', async () => {
    await seedInsight();
    await post('/connect/insights/mark', { ws, stableKey: KEY, status: 'ignored' });
    await post('/connect/insights/mark', { ws, stableKey: KEY, status: 'open' });
    expect(await statusOf()).toBe('open');
  });

  // The response reports the status READ BACK from the row, so the card can
  // never render a success the database did not accept.
  it('answers 404 for a stable key this workspace does not have, and claims nothing', async () => {
    const res = await post('/connect/insights/mark', { ws, stableKey: 'nope', status: 'ignored' });
    expect(res.status).toBe(404);
    expect((await readJson<Row>(res)).error).toBe('unknown_insight');
  });

  it('will not mark another workspace row', async () => {
    await seedInsight();
    const res = await post('/connect/insights/mark', { ws: otherWs, stableKey: KEY, status: 'ignored' });
    expect(res.status).toBe(404);
    expect(await statusOf()).toBe('open');
  });

  it('refuses a status outside open / acted / ignored', async () => {
    await seedInsight();
    for (const status of ['resolved', 'regressed', 'deleted', '', null, 7]) {
      const res = await post('/connect/insights/mark', { ws, stableKey: KEY, status });
      expect(res.status, String(status)).toBe(400);
    }
    expect(await statusOf()).toBe('open');
  });

  it('refuses a bad workspace and a missing key', async () => {
    expect((await post('/connect/insights/mark', { ws: 'not-a-uuid', stableKey: KEY, status: 'ignored' })).status).toBe(400);
    expect((await post('/connect/insights/mark', { ws, status: 'ignored' })).status).toBe(400);
    expect((await post('/connect/insights/mark', { ws, stableKey: 'x'.repeat(400), status: 'ignored' })).status).toBe(400);
  });
});

describe('POST /board — raising a ticket', () => {
  it('stores it and reads it back on the workspace board', async () => {
    const res = await post('/connect/board', ticket());
    expect(res.status).toBe(200);
    const rows = await board();
    expect(rows).toHaveLength(1);
    const t = rows[0]!;
    expect(t.title).toBe('Fix the rage clicks on /pricing');
    expect(t.source).toBe('insight');
    expect(t.stableKey).toBe(KEY);
    expect(t.status).toBe('todo');
    expect(t.severity).toBe('warn');
    expect(t.detail).toEqual([{ name: 'Rage clicks', value: 41 }]);
    expect(t.metric).toEqual({ name: 'friction.rage', value: 41 });
    expect(t.context).toBe('the week of 16 Aug');
  });

  it('opens with one history entry, timed by the server', async () => {
    await post('/connect/board', ticket());
    const t = (await board())[0]!;
    expect(t.history).toHaveLength(1);
    expect(t.history[0].event).toBe('opened');
    expect(Number.isNaN(Date.parse(t.history[0].at))).toBe(false);
  });

  // One finding, one ticket. Raising it twice must not give the owner two
  // cards for the same thing — the unique key is (workspace, source, ref).
  it('is idempotent: raising the same finding twice keeps one ticket', async () => {
    await post('/connect/board', ticket());
    await post('/connect/board', ticket());
    expect((await board())).toHaveLength(1);
  });

  it('re-raising does not reset a ticket already in progress', async () => {
    await post('/connect/board', ticket());
    await post('/connect/board/status', { ws, source: 'insight', ref: KEY, status: 'inprogress' });
    await post('/connect/board', ticket());
    const t = (await board())[0]!;
    expect(t.status).toBe('inprogress');
  });

  it('takes a hand-written ticket with no finding behind it', async () => {
    const res = await post('/connect/board', {
      ws, source: 'manual', ref: 'manual-1', title: 'Call the supplier', severity: 'info',
    });
    expect(res.status).toBe(200);
    const t = (await board())[0]!;
    expect(t.source).toBe('manual');
    expect(t.stableKey).toBeNull();
  });

  it('refuses a ticket with no title — the board would have nothing to show', async () => {
    expect((await post('/connect/board', ticket({ title: '   ' }))).status).toBe(400);
    expect((await post('/connect/board', ticket({ title: undefined }))).status).toBe(400);
  });

  it('refuses an unknown source, an unknown severity and a bad workspace', async () => {
    expect((await post('/connect/board', ticket({ source: 'wherever' }))).status).toBe(400);
    expect((await post('/connect/board', ticket({ severity: 'catastrophic' }))).status).toBe(400);
    expect((await post('/connect/board', ticket({ ws: 'not-a-uuid' }))).status).toBe(400);
  });

  // The check in migration 0113: an insight ticket without its key could never
  // be got back to its finding, which is the whole point of the link.
  it('refuses an insight ticket with no stable key', async () => {
    expect((await post('/connect/board', ticket({ stableKey: undefined }))).status).toBe(400);
  });

  // Task 20 fix round 1. `raiseActionTicket` (taskStore.js) raises a ticket
  // from a Site health `actionsFor('health', …)` item — every one of which
  // carries a `stableKey`. The check at :181 is symmetric: a NON-insight
  // source must carry NO stable key, exactly like a manual ticket, or the
  // migration 0113 constraint (and this 400) refuses it. `ref: item.id` is
  // the identity a health ticket travels on instead.
  it('takes a health ticket with a ref and no stable key', async () => {
    const res = await post('/connect/board', {
      ws, source: 'health', ref: 'health:vital:lcp', title: 'LCP is poor at p75.', severity: 'broken',
    });
    expect(res.status).toBe(200);
    const t = (await board())[0]!;
    expect(t.source).toBe('health');
    expect(t.ref).toBe('health:vital:lcp');
    expect(t.stableKey).toBeNull();
  });

  it('refuses a health ticket carrying a stable key', async () => {
    const res = await post('/connect/board', {
      ws, source: 'health', ref: 'health:vital:lcp', stableKey: 'health:vital:LCP',
      title: 'LCP is poor at p75.', severity: 'broken',
    });
    expect(res.status).toBe(400);
    expect((await readJson<Row>(res)).error).toBe('bad_stable_key');
  });
});

describe('GET /board — what the board can show', () => {
  it('names the workspace by joining, rather than storing a second copy', async () => {
    await post('/connect/board', ticket());
    const t = (await board())[0]!;
    expect(t.wsName).toBe('board test');
  });

  // "Wired across and seen across": the ticket has to say where it came from,
  // and the link has to be live rather than a frozen copy of the wording.
  it('shows the live finding behind an insight ticket', async () => {
    await seedInsight();
    await post('/connect/board', ticket());
    const t = (await board())[0]!;
    expect(t.insight).toEqual({
      surface: 'friction', status: 'open', title: 'Rage clicks on /pricing', lastSeenAt: expect.any(String),
    });
  });

  // Tasks redesign (app audit 2026-09-30): "still found by the weekly check of
  // Oct 5" needs the date a run last found the finding. A tick writes 'acted'
  // itself, so the status alone proves nothing on a Done task; this date does.
  it('carries the date a weekly check last found the finding', async () => {
    await seedInsight();
    await driver.exec(
      `update insights set last_seen_at = '2026-10-05T07:00:10.166Z' where workspace_id = $1 and stable_key = $2`,
      [ws, KEY],
    );
    await post('/connect/board', ticket());
    const t = (await board())[0]!;
    expect(t.insight.lastSeenAt).toBe('2026-10-05T07:00:10.166Z');
  });

  it('says so when the finding behind a ticket is gone, instead of guessing', async () => {
    await post('/connect/board', ticket());
    const t = (await board())[0]!;
    expect(t.insight).toBeNull();
    // The ticket itself survives: the owner's work does not vanish with the row.
    expect(t.title).toBe('Fix the rage clicks on /pricing');
  });

  it('never returns another workspace tickets', async () => {
    await post('/connect/board', ticket());
    expect((await board(`ws=${otherWs}`))).toEqual([]);
  });

  it('refuses a bad workspace', async () => {
    expect((await get('/connect/board?ws=not-a-uuid')).status).toBe(400);
  });
});

describe('POST /board/status — moving a ticket', () => {
  beforeEach(async () => {
    await post('/connect/board', ticket());
  });

  const only = async (): Promise<Row> => (await board())[0]!;

  it('moves it and stamps when', async () => {
    await post('/connect/board/status', { ws, source: 'insight', ref: KEY, status: 'inprogress' });
    const t = await only();
    expect(t.status).toBe('inprogress');
    expect(Number.isNaN(Date.parse(t.statusChangedAt))).toBe(false);
  });

  it('records every move in the history, in order, with the server clock', async () => {
    await post('/connect/board/status', { ws, source: 'insight', ref: KEY, status: 'inprogress' });
    await post('/connect/board/status', { ws, source: 'insight', ref: KEY, status: 'completed' });
    const t = await only();
    expect(t.history.map((h: { event: string }) => h.event)).toEqual(['opened', 'started', 'completed']);
  });

  it('does not record a move that did not happen', async () => {
    await post('/connect/board/status', { ws, source: 'insight', ref: KEY, status: 'inprogress' });
    await post('/connect/board/status', { ws, source: 'insight', ref: KEY, status: 'inprogress' });
    expect((await only()).history).toHaveLength(2);
  });

  it('sets and clears the completed stamp as the ticket moves', async () => {
    await post('/connect/board/status', { ws, source: 'insight', ref: KEY, status: 'completed' });
    expect((await only()).completedAt).not.toBeNull();
    await post('/connect/board/status', { ws, source: 'insight', ref: KEY, status: 'todo' });
    expect((await only()).completedAt).toBeNull();
  });

  it('archives and restores', async () => {
    await post('/connect/board/status', { ws, source: 'insight', ref: KEY, archived: true });
    expect((await only()).archivedAt).not.toBeNull();
    await post('/connect/board/status', { ws, source: 'insight', ref: KEY, archived: false });
    expect((await only()).archivedAt).toBeNull();
  });

  it('refuses a status the board does not have', async () => {
    expect((await post('/connect/board/status', { ws, source: 'insight', ref: KEY, status: 'done' })).status).toBe(400);
    expect((await only()).status).toBe('todo');
  });

  it('answers 404 for a ticket that is not there', async () => {
    const res = await post('/connect/board/status', { ws, source: 'insight', ref: 'other', status: 'completed' });
    expect(res.status).toBe(404);
  });

  it('will not move another workspace ticket', async () => {
    const res = await post('/connect/board/status', { ws: otherWs, source: 'insight', ref: KEY, status: 'completed' });
    expect(res.status).toBe(404);
    expect((await only()).status).toBe('todo');
  });
});

describe('completing a ticket ticks the finding off, and back', () => {
  // The owner's ask, wired end to end: what happens on the board has to show up
  // on the What-to-do card, or the two surfaces are telling different stories.
  it('marks the insight acted when its ticket is completed', async () => {
    await seedInsight();
    await post('/connect/board', ticket());
    await post('/connect/board/status', { ws, source: 'insight', ref: KEY, status: 'completed' });
    expect(await statusOf()).toBe('acted');
  });

  it('puts the finding back on the list when the ticket is reopened', async () => {
    await seedInsight();
    await post('/connect/board', ticket());
    await post('/connect/board/status', { ws, source: 'insight', ref: KEY, status: 'completed' });
    await post('/connect/board/status', { ws, source: 'insight', ref: KEY, status: 'todo' });
    expect(await statusOf()).toBe('open');
  });

  it('leaves a hand-written ticket alone — there is no finding to tick off', async () => {
    await post('/connect/board', { ws, source: 'manual', ref: 'm1', title: 'Call the supplier' });
    const res = await post('/connect/board/status', { ws, source: 'manual', ref: 'm1', status: 'completed' });
    expect(res.status).toBe(200);
  });

  it('does not fail the ticket move when the finding behind it is gone', async () => {
    await post('/connect/board', ticket());
    const res = await post('/connect/board/status', { ws, source: 'insight', ref: KEY, status: 'completed' });
    expect(res.status).toBe(200);
    const t = (await board())[0]!;
    expect(t.status).toBe('completed');
  });
});

describe('every route lives under the /connect/ prefix staging rewrites', () => {
  // staging/vercel.json rewrites `/connect/:path*` to this service and nothing
  // else reaches it. A bare `/board` works on a dev machine and 404s in
  // staging, so these assert the prefix rather than trusting it.
  it('answers nothing at all on the bare paths', async () => {
    expect((await get(`/board?ws=${ws}`)).status).toBe(404);
    expect((await post('/board', ticket())).status).toBe(404);
    expect((await post('/board/status', { ws, source: 'insight', ref: KEY, status: 'todo' })).status).toBe(404);
    expect((await post('/insights/mark', { ws, stableKey: KEY, status: 'ignored' })).status).toBe(404);
  });

  it('answers on the prefixed paths', async () => {
    expect((await get(`/connect/board?ws=${ws}`)).status).toBe(200);
  });
});

describe('re-raising a ticket never blanks its snapshot', () => {
  // The frozen evidence and metric are what "then vs now" compares — migration
  // 0113's own header calls them the whole point of the row. A card holding a
  // thinner copy of the finding (a restored one, say) must not erase them by
  // raising the same ticket again.
  it('keeps the detail, metric, body and context when a thinner copy is re-raised', async () => {
    await post('/connect/board', ticket());
    const res = await post('/connect/board', {
      ws, source: 'insight', ref: KEY, stableKey: KEY,
      title: 'Fix the rage clicks on /pricing',
      detail: [], metric: null, body: null, context: null, path: null, severity: null,
    });
    expect(res.status).toBe(200);
    const t = (await board())[0]!;
    expect(t.detail).toEqual([{ name: 'Rage clicks', value: 41 }]);
    expect(t.metric).toEqual({ name: 'friction.rage', value: 41 });
    expect(t.body).toBe('People clicked the same spot repeatedly.');
    expect(t.context).toBe('the week of 16 Aug');
    expect(t.path).toBe('/pricing');
    expect(t.severity).toBe('warn');
  });

  it('still lets a real re-raise update the wording and refresh the snapshot', async () => {
    await post('/connect/board', ticket());
    await post('/connect/board', ticket({
      title: 'Reworded', body: 'New wording.', detail: [{ name: 'Rage clicks', value: 77 }],
      metric: { name: 'friction.rage', value: 77 },
    }));
    const t = (await board())[0]!;
    expect(t.title).toBe('Reworded');
    expect(t.body).toBe('New wording.');
    expect(t.detail).toEqual([{ name: 'Rage clicks', value: 77 }]);
    expect(t.metric).toEqual({ name: 'friction.rage', value: 77 });
  });
});

describe('GET /connect/board?scope=all — one board across the account', () => {
  // "Wired across AND SEEN ACROSS". The read was per-workspace while every card
  // printed a workspace name it could never vary — the label was built and the
  // feature was not.
  it('returns every workspace tickets, each naming its own workspace', async () => {
    await post('/connect/board', ticket());
    await post('/connect/board', { ws: otherWs, source: 'manual', ref: 'm1', title: 'Theirs' });
    const rows = (await board('scope=all'));
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.wsName).sort()).toEqual(['board test', 'somebody else']);
  });

  it('carries each ticket own workspace id, so a move can be addressed to it', async () => {
    await post('/connect/board', { ws: otherWs, source: 'manual', ref: 'm1', title: 'Theirs' });
    const row = (await board('scope=all'))[0]!;
    expect(row.ws).toBe(otherWs);
    // ...and that id is the one the move has to use.
    expect((await post('/connect/board/status', { ws: row.ws, source: 'manual', ref: 'm1', status: 'completed' })).status)
      .toBe(200);
  });

  it('still scopes to one workspace when asked for one', async () => {
    await post('/connect/board', ticket());
    await post('/connect/board', { ws: otherWs, source: 'manual', ref: 'm1', title: 'Theirs' });
    expect((await board())).toHaveLength(1);
  });

  it('still refuses a bad workspace when scope is not all', async () => {
    expect((await get('/connect/board?ws=not-a-uuid')).status).toBe(400);
    expect((await get('/connect/board?ws=not-a-uuid&scope=nope')).status).toBe(400);
  });

  it('is still behind the role gate', async () => {
    expect((await get('/connect/board?scope=all', {})).status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// OBS-32 (a). The board had no order of its own: `readBoard` sorted by
// `opened_at desc` and the drop position a drag produced was discarded, so a
// drag within a column did nothing. `board_items.position` (migration 0121) is
// what a column's order is stored in, and this route is the only thing that
// writes it.
//
// The route takes a LIST rather than one row's index: the board is one board
// across every workspace and the client renumbers a whole column at a time, so
// there is no arithmetic to run out of and no per-row race to lose.
// ---------------------------------------------------------------------------
describe('POST /board/order — the column keeps the order the owner put it in', () => {
  const raise = (ref: string) =>
    post('/connect/board', ticket({ source: 'manual', ref, stableKey: null, title: ref }));
  const refs = async (query = `ws=${ws}`) => (await board(query)).map((r) => r.ref);

  const seedThree = async () => {
    for (const ref of ['one', 'two', 'three']) await raise(ref);
  };

  it('reads back in the order it was given', async () => {
    await seedThree();
    const res = await post('/connect/board/order', {
      items: [
        { ws, source: 'manual', ref: 'two' },
        { ws, source: 'manual', ref: 'three' },
        { ws, source: 'manual', ref: 'one' },
      ],
    });
    expect(res.status).toBe(200);
    expect((await readJson<Row>(res)).moved).toBe(3);
    expect(await refs()).toEqual(['two', 'three', 'one']);
  });

  it('keeps that order across a re-raise of one of the tickets', async () => {
    await seedThree();
    await post('/connect/board/order', {
      items: ['three', 'one', 'two'].map((ref) => ({ ws, source: 'manual', ref })),
    });
    await raise('one');
    expect(await refs()).toEqual(['three', 'one', 'two']);
  });

  it('orders one board across two workspaces in a single call', async () => {
    await raise('mine');
    await post('/connect/board', ticket({ ws: otherWs, source: 'manual', ref: 'theirs', stableKey: null }));
    const res = await post('/connect/board/order', {
      items: [
        { ws: otherWs, source: 'manual', ref: 'theirs' },
        { ws, source: 'manual', ref: 'mine' },
      ],
    });
    expect(res.status).toBe(200);
    expect(await refs('scope=all')).toEqual(['theirs', 'mine']);
  });

  // Newest first is what the board did before it had an order of its own, and
  // it is still what an untouched column shows.
  it('leaves a column nobody has ordered in newest-first order', async () => {
    await seedThree();
    expect(await refs()).toEqual(['three', 'two', 'one']);
  });

  it('does not count a ticket that is not there as moved', async () => {
    await raise('one');
    const res = await post('/connect/board/order', {
      items: [
        { ws, source: 'manual', ref: 'one' },
        { ws, source: 'manual', ref: 'ghost' },
      ],
    });
    expect((await readJson<Row>(res)).moved).toBe(1);
  });

  it('will not order another workspace ticket through the wrong workspace id', async () => {
    await post('/connect/board', ticket({ ws: otherWs, source: 'manual', ref: 'theirs', stableKey: null }));
    const res = await post('/connect/board/order', {
      items: [{ ws, source: 'manual', ref: 'theirs' }],
    });
    expect((await readJson<Row>(res)).moved).toBe(0);
  });

  it('refuses a body that is not a list of tickets', async () => {
    for (const body of [{}, { items: 'two' }, { items: [{ ws, source: 'manual' }] },
      { items: [{ ws: 'not-a-uuid', source: 'manual', ref: 'one' }] },
      { items: [{ ws, source: 'nonsense', ref: 'one' }] }]) {
      expect((await post('/connect/board/order', body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('refuses an empty list rather than pretending it ordered something', async () => {
    expect((await post('/connect/board/order', { items: [] })).status).toBe(400);
  });

  it('is behind the role gate and under the /connect/ prefix', async () => {
    await raise('one');
    const body = { items: [{ ws, source: 'manual', ref: 'one' }] };
    expect((await post('/connect/board/order', body, { 'content-type': 'application/json' })).status).toBe(401);
    expect((await post('/board/order', body)).status).toBe(404);
  });
});

describe('a ticket that just changed column lands where the owner can see it', () => {
  // Without this a card moved by the Start/Complete buttons would keep the
  // position it had in its old column and could land anywhere in the new one.
  it('puts it at the top of the column it moved into', async () => {
    for (const ref of ['one', 'two']) {
      await post('/connect/board', ticket({ source: 'manual', ref, stableKey: null, title: ref }));
    }
    await post('/connect/board/order', {
      items: ['one', 'two'].map((ref) => ({ ws, source: 'manual', ref })),
    });
    await post('/connect/board', ticket({ source: 'manual', ref: 'three', stableKey: null, title: 'three' }));
    await post('/connect/board/status', { ws, source: 'manual', ref: 'three', status: 'inprogress' });
    await post('/connect/board/status', { ws, source: 'manual', ref: 'three', status: 'todo' });
    expect((await board()).map((r) => r.ref)).toEqual(['three', 'one', 'two']);
  });
});


// ---------------------------------------------------------------------------
// OBS-42 (b) / OBS-32 (f). "Team & activity" was showing neither.
//
// The Activity half was the TASK BOARD's audit log, kept in `localStorage`,
// capped at 200 entries, empty until somebody used the Tasks page and gone on a
// cache clear. It was labelled as the workspace's activity, which it was not:
// it was a list of what ONE BROWSER had done.
//
// The board already had a real, server-stamped audit — `board_items.history`,
// written by this service with `now()` precisely so a client clock cannot put
// it out of order. It was only ever read one ticket at a time, in the drawer.
// This route reads it across the board, which is what a workspace activity feed
// actually is. Nothing new is stored and nothing is attributed to a person the
// service cannot identify.
// ---------------------------------------------------------------------------
describe('GET /board/activity — the log is the board history, on the server', () => {
  const raise = (ref: string, over: Record<string, unknown> = {}) =>
    post('/connect/board', ticket({ source: 'manual', ref, stableKey: null, title: ref, ...over }));
  const activity = async (query = `ws=${ws}`): Promise<Row[]> =>
    (await readJson<{ items: Row[] }>(await get(`/connect/board/activity?${query}`))).items;

  it('answers every move on the board, newest first', async () => {
    await raise('one');
    await post('/connect/board/status', { ws, source: 'manual', ref: 'one', status: 'inprogress' });
    await post('/connect/board/status', { ws, source: 'manual', ref: 'one', status: 'completed' });
    expect((await activity()).map((r) => r.event)).toEqual(['completed', 'started', 'opened']);
  });

  it('names the ticket and the workspace each entry belongs to', async () => {
    await raise('one');
    const [entry] = await activity();
    expect(entry!.text).toBe('one');
    expect(entry!.wsName).toBe('board test');
    expect(entry!.ws).toBe(ws);
    expect(entry!.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  // Archiving was in the browser-local log and NOT in the server history, so
  // moving the log to the server would have quietly lost it.
  it('records archiving and restoring, which the ticket history did not', async () => {
    await raise('one');
    await post('/connect/board/status', { ws, source: 'manual', ref: 'one', status: 'completed' });
    await post('/connect/board/status', { ws, source: 'manual', ref: 'one', archived: true });
    await post('/connect/board/status', { ws, source: 'manual', ref: 'one', archived: false });
    expect((await activity()).map((r) => r.event).slice(0, 2)).toEqual(['unarchived', 'archived']);
  });

  it('does not record an archive that changed nothing', async () => {
    await raise('one');
    await post('/connect/board/status', { ws, source: 'manual', ref: 'one', archived: false });
    expect((await activity()).map((r) => r.event)).toEqual(['opened']);
  });

  it('reads one workspace, or every workspace across the account', async () => {
    await raise('mine');
    await post('/connect/board', ticket({ ws: otherWs, source: 'manual', ref: 'theirs', stableKey: null }));
    expect((await activity()).map((r) => r.text)).toEqual(['mine']);
    expect((await activity('scope=all')).map((r) => r.text).sort()).toEqual(['Fix the rage clicks on /pricing', 'mine']);
  });

  // The activity log still writes a literal 'owner' (`lib/board-store.ts:384`).
  // That was HONEST when the only actor was a shared secret; since Phase 2 the
  // service knows the account behind every write (`authz.account.email`) and
  // could name it. Naming a real person in a log is a product/privacy decision,
  // not a cleanup, so it is left as it is and recorded here rather than changed
  // in passing — see the report for this slice.
  it('attributes every entry to the owner account and never to a named person', async () => {
    await raise('one');
    for (const entry of await activity()) expect(entry.user).toBe('owner');
  });

  it('caps how much it will return, and says the cap it used', async () => {
    for (const ref of ['one', 'two', 'three']) await raise(ref);
    const res = await get(`/connect/board/activity?ws=${ws}&limit=2`);
    expect((await readJson<{ items: Row[] }>(res)).items).toHaveLength(2);
    expect((await activity(`ws=${ws}&limit=0`)).length).toBeGreaterThan(0);
  });

  it('refuses a bad workspace, sits behind the role gate, and lives under /connect/', async () => {
    expect((await get('/connect/board/activity?ws=not-a-uuid')).status).toBe(400);
    expect((await get(`/connect/board/activity?ws=${ws}`, {})).status).toBe(401);
    expect((await get(`/board/activity?ws=${ws}`)).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// OBS-32 (c). Every mutation was followed by a full re-read of the board, so a
// click cost two round trips and the whole board re-rendered from scratch. The
// reason it re-read was sound — the SERVER owns the history and the completed
// stamp, and mirroring those rules in the browser is how the two drift — so the
// fix is not to stop reading them back but to return them from the write.
// ---------------------------------------------------------------------------
describe('a write answers with the row it wrote', () => {
  const raise = (ref: string) =>
    post('/connect/board', ticket({ source: 'manual', ref, stableKey: null, title: ref }));

  it('raising a ticket answers the stored row, id and all', async () => {
    const item = (await readJson<Row>(await raise('one'))).item;
    expect(item.id).toEqual(expect.any(String));
    expect(item.title).toBe('one');
    expect(item.status).toBe('todo');
    expect(item.wsName).toBe('board test');
    expect(item.history.map((h: Row) => h.event)).toEqual(['opened']);
  });

  it('moving a ticket answers its new history and its completed stamp', async () => {
    await raise('one');
    const done = (await readJson<Row>(
      await post('/connect/board/status', { ws, source: 'manual', ref: 'one', status: 'completed' }),
    )).item;
    expect(done.status).toBe('completed');
    expect(done.completedAt).toEqual(expect.any(String));
    expect(done.history.map((h: Row) => h.event)).toEqual(['opened', 'completed']);

    const back = (await readJson<Row>(
      await post('/connect/board/status', { ws, source: 'manual', ref: 'one', status: 'todo' }),
    )).item;
    expect(back.completedAt).toBeNull();
  });

  it('archiving answers the archived row', async () => {
    await raise('one');
    await post('/connect/board/status', { ws, source: 'manual', ref: 'one', status: 'completed' });
    const res = await post('/connect/board/status', { ws, source: 'manual', ref: 'one', archived: true });
    expect((await readJson<Row>(res)).item.archivedAt).toEqual(expect.any(String));
  });
});
