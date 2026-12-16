import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { resolveRangeKey } from '../lib/ask-pins-route.ts';
import { JWT_SECRET, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * D6 / D7 ON THE WIRE.
 *
 * The assertions that matter are about calls that must NOT happen. Rendering
 * the grid runs nothing. Pressing a pin with no new events runs nothing and
 * SAVES nothing. A second press during a re-run starts nothing. At the
 * ceiling, nothing. `calls` counts every fetch the service makes.
 */

const ENV = {
  // Ask is switched off unless the deployment says otherwise
  // (packages/db/src/ask-switch.ts); this suite exercises it switched on.
  CVL_ASK_ENABLED: '1',
  PREVIEW_BASE_URL: 'http://localhost:3000',
  OPENROUTER_API_KEY: 'test-key',
  SUPABASE_JWT_SECRET: JWT_SECRET,
};

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let strangerWs: string;
let server: Server;
let base: string;
let owner: Principal;
let calls = 0;

const authed: Record<string, string> = { 'content-type': 'application/json' };

const encoder = new TextEncoder();
const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
  calls += 1;
  const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  if (body.stream !== true) {
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '{"tools":[],"skills":[]}' } }], usage: { cost: 0.0001 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  const lines = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: 'Nothing has arrived from this site.' } }] })}`,
    `data: ${JSON.stringify({ choices: [{ finish_reason: 'stop' }], usage: { cost: 0.002 } })}`,
    'data: [DONE]',
  ];
  return new Response(
    new ReadableStream({
      start(c) {
        for (const l of lines) c.enqueue(encoder.encode(`${l}\n`));
        c.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}) as unknown as typeof fetch;

const post = (body: unknown) =>
  fetch(`${base}/connect/ask/pins`, { method: 'POST', headers: authed, body: JSON.stringify(body) });
const get = () => fetch(`${base}/connect/ask/pins?ws=${ws}`, { headers: authed });

interface PinBody {
  pin?: { id: string; prompt: string; as_of: string | null; running: boolean };
  pins?: Array<{ id: string }>;
  line?: string | null;
  ran?: boolean;
  error?: string;
}

const event = async (at: string) => {
  await driver.query(
    `insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id,
                            occurred_at, received_at, is_internal)
     values ($1, gen_random_uuid(), 'pageview', gen_random_uuid(), $2, $3::timestamptz, $3::timestamptz, false)`,
    [ws, `s-${at}-${Math.random()}`, at],
  );
};

/**
 * AN INSTANT THAT IS ALWAYS AFTER THE PIN'S LAST RUN.
 *
 * A pin re-runs when the workspace's newest event is newer than `last_run_at`,
 * and `last_run_at` is `now()` — so "an event has arrived since" cannot be
 * written as a literal. It was: `'2026-09-24T11:00:00Z'`, which was in the
 * future when the test was written, drew level at 11:00 UTC on 2026-09-24 and
 * turned master red at 11:08. The other two literals in this file are events
 * that must be OLDER than the run, so a past date is correct for them and they
 * stay.
 */
const justAfterNow = () => new Date(Date.now() + 60_000).toISOString();

const turnCount = async () => {
  const rows = await driver.query<{ n: string }>(
    `select count(*)::text as n from ask_turns where workspace_id = $1`,
    [ws],
  );
  return Number(rows[0]?.n ?? 0);
};

const makePin = async (prompt = 'What is broken right now?') =>
  ((await (await post({ ws, action: 'create', prompt })).json()) as PinBody).pin!;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('pins route', 'https://shop.example')).workspace_id;
  strangerWs = (await db.createWorkspace('not mine')).workspace_id;
  owner = await seedPrincipal(db, 'pins-owner@example.com');
  await grant(db, ws, owner, 'owner');
  authed.cookie = owner.cookie;
  server = createConnectServer({ env: ENV, store: driver, fetchImpl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  calls = 0;
  await driver.query('delete from ask_pins where workspace_id = $1 or workspace_id = $2', [ws, strangerWs]);
  await driver.query('delete from events_v2 where workspace_id = $1', [ws]);
  await driver.query('delete from ask_turns where workspace_id = $1', [ws]);
});

describe('the range key, resolved again at every re-run', () => {
  const today = new Date('2026-09-24T12:00:00Z');

  it('means the seven days ending today, whenever today is', () => {
    expect(resolveRangeKey('7d', today)).toEqual({ key: '7d', from: '2026-09-18', to: '2026-09-24' });
    expect(resolveRangeKey('7d', new Date('2026-10-24T12:00:00Z'))).toEqual({
      key: '7d',
      from: '2026-10-18',
      to: '2026-10-24',
    });
  });

  it('resolves the other keys the dashboard uses', () => {
    expect(resolveRangeKey('today', today)?.from).toBe('2026-09-24');
    expect(resolveRangeKey('yesterday', today)?.from).toBe('2026-09-23');
    expect(resolveRangeKey('30d', today)?.from).toBe('2026-08-26');
  });

  it('runs with no window rather than an invented one', () => {
    // A `custom` range's dates were the point and this pin did not keep them.
    expect(resolveRangeKey('custom', today)).toBeNull();
    expect(resolveRangeKey(null, today)).toBeNull();
  });
});

describe('rendering the grid', () => {
  it('runs nothing and saves nothing', async () => {
    await makePin();
    calls = 0;
    const before = await turnCount();
    const body = (await (await get()).json()) as PinBody;
    expect(body.pins?.length).toBe(1);
    expect(calls, 'rendering the grid called a model').toBe(0);
    expect(await turnCount(), 'rendering the grid saved a turn').toBe(before);
  });

  it('refuses a caller with no cookie', async () => {
    const res = await fetch(`${base}/connect/ask/pins?ws=${ws}`, {
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(401);
  });
});

describe('pressing a pin with nothing new', () => {
  it('shows the stored answer, says how fresh it is, and saves no turn', async () => {
    await event('2026-09-20T10:00:00Z');
    const pin = await makePin();
    // One real re-run, so there is something stored to come back to.
    await post({ ws, action: 'open', id: pin.id });
    const after = await turnCount();
    calls = 0;

    const body = (await (await post({ ws, action: 'open', id: pin.id })).json()) as PinBody;
    expect(body.ran).toBe(false);
    expect(body.line).toMatch(/nothing new since/);
    expect(body.line).toMatch(/^as of /);
    expect(calls, 'a pin with nothing new called a model').toBe(0);
    expect(await turnCount(), 'a pin with nothing new saved a turn').toBe(after);
  });

  it('re-runs anyway when the owner presses Refresh', async () => {
    await event('2026-09-20T10:00:00Z');
    const pin = await makePin();
    await post({ ws, action: 'open', id: pin.id });
    calls = 0;
    const body = (await (await post({ ws, action: 'refresh', id: pin.id })).json()) as PinBody;
    expect(body.ran).toBe(true);
    expect(calls).toBeGreaterThan(0);
  });
});

describe('pressing a pin when an event has arrived', () => {
  it('re-runs, saves the turn in the pin’s own thread as `pin`, and moves the clock on', async () => {
    const pin = await makePin();
    await post({ ws, action: 'open', id: pin.id });
    await event(justAfterNow());
    const body = (await (await post({ ws, action: 'open', id: pin.id })).json()) as PinBody;
    expect(body.ran).toBe(true);

    const rows = await driver.query<{ entry: string | null; conversation_id: string }>(
      `select entry, conversation_id from ask_turns where workspace_id = $1 order by created_at desc limit 1`,
      [ws],
    );
    expect(rows[0]?.entry, 'a pin re-run was not labelled `pin`').toBe('pin');
    const pinRow = await driver.query<{ conversation_id: string; last_run_at: string | null }>(
      `select conversation_id, last_run_at from ask_pins where id = $1`,
      [pin.id],
    );
    expect(rows[0]?.conversation_id).toBe(pinRow[0]?.conversation_id);
    expect(pinRow[0]?.last_run_at).not.toBeNull();
  });

  it('keeps that thread out of the conversation list', async () => {
    const pin = await makePin();
    await post({ ws, action: 'open', id: pin.id });
    const list = (await (await fetch(`${base}/connect/ask/list?ws=${ws}`, { headers: authed })).json()) as {
      conversations: Array<{ id: string }>;
    };
    const pinRow = await driver.query<{ conversation_id: string }>(
      `select conversation_id from ask_pins where id = $1`,
      [pin.id],
    );
    expect(list.conversations.map((c) => c.id)).not.toContain(pinRow[0]?.conversation_id);
  });
});

describe('two presses at once', () => {
  it('starts one re-run and shows the other the running state', async () => {
    const pin = await makePin();
    // Claim it out of band, as an in-flight run would have.
    await driver.query(`update ask_pins set run_started_at = now() where id = $1`, [pin.id]);
    calls = 0;
    const body = (await (await post({ ws, action: 'refresh', id: pin.id })).json()) as PinBody;
    expect(body.ran).toBe(false);
    expect(body.line).toBe('Refreshing…');
    expect(calls, 'a second press while one was running spent money').toBe(0);
  });
});

describe('at the daily ceiling', () => {
  it('shows the cached answer, says why, and calls no model', async () => {
    const pin = await makePin();
    await driver.query(`update workspaces set operator_daily_cost_cap_usd = 0 where id = $1`, [ws]);
    calls = 0;
    const body = (await (await post({ ws, action: 'refresh', id: pin.id })).json()) as PinBody;
    expect(body.ran).toBe(false);
    expect(body.line).toMatch(/daily spending ceiling/);
    expect(calls, 'a pin at the ceiling called a model').toBe(0);
    await driver.query(`update workspaces set operator_daily_cost_cap_usd = null where id = $1`, [ws]);
  });
});

describe('on a platform day whose holds leave no room (CVL-654)', () => {
  it('a refresh calls no model', async () => {
    const pin = await makePin();
    // Another caller's live hold fills the platform day ($20 default cap); the day's own spend stays under it.
    await driver.query(`insert into platform_spend_holds (workspace_id, usd_max) values ($1, 20)`, [ws]);
    calls = 0;
    try {
      await post({ ws, action: 'refresh', id: pin.id });
      expect(calls, 'a pin on a held platform day called a model').toBe(0);
    } finally {
      await driver.query('delete from platform_spend_holds');
    }
  });
});

describe('whose pin it is', () => {
  it('answers 404 for a pin in another workspace, on every verb', async () => {
    const theirs = await driver.query<{ id: string }>(
      `insert into ask_conversations (workspace_id, title, is_pin) values ($1, 'theirs', true) returning id`,
      [strangerWs],
    );
    const pinId = (
      await driver.query<{ id: string }>(
        `insert into ask_pins (workspace_id, prompt, conversation_id) values ($1, 'theirs', $2) returning id`,
        [strangerWs, theirs[0]!.id],
      )
    )[0]!.id;
    for (const action of ['open', 'refresh', 'unpin']) {
      const res = await post({ ws, action, id: pinId });
      expect(res.status, `${action} reached another workspace`).toBe(404);
    }
  });

  it('unpins its own, and the row is gone', async () => {
    const pin = await makePin();
    expect((await post({ ws, action: 'unpin', id: pin.id })).status).toBe(200);
    const body = (await (await get()).json()) as PinBody;
    expect(body.pins?.map((p) => p.id)).not.toContain(pin.id);
  });
});
