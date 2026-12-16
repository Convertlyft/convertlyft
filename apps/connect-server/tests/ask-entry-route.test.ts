import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { readAppOpenDays } from '../lib/ask-events.ts';
import { JWT_SECRET, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * D13a ON THE WIRE — the label the browser sends, and the day it records.
 *
 * The label is checked against the list before anything else happens, because
 * the two things that must not happen when it is wrong are a turn row and a
 * model call. `calls` counts the second; a thread read counts the first.
 *
 * `mcp` IS THE SERVER'S WORD. A browser that sends it is refused, so the one
 * label that means "asked through the machine door" cannot be claimed by the
 * door that is not it.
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
/** A workspace the caller is NOT a member of. */
let strangerWs: string;
let server: Server;
let base: string;
let owner: Principal;

const authed: Record<string, string> = { 'content-type': 'application/json' };

/** Every model call the stub saw. A refused label must leave this empty. */
let calls = 0;

const encoder = new TextEncoder();
const delta = (text: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}`;
const finish = (reason: string, cost?: number) =>
  `data: ${JSON.stringify({ choices: [{ finish_reason: reason }], ...(cost === undefined ? {} : { usage: { cost } }) })}`;

const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  calls += 1;
  if (body.stream !== true) {
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '{"tools":[],"skills":[]}' } }], usage: { cost: 0.0001 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  const lines = [delta('Nothing to report.'), finish('stop', 0.002), 'data: [DONE]'];
  return new Response(
    new ReadableStream({
      start(c) {
        for (const line of lines) c.enqueue(encoder.encode(`${line}\n`));
        c.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}) as unknown as typeof fetch;

const post = (path: string, body: unknown, headers: Record<string, string> = authed) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

/** The entry label stored on every turn of a thread, straight from the row. */
async function storedEntries(conversationId: string): Promise<Array<string | null>> {
  const rows = await driver.query<{ entry: string | null }>(
    `select entry from ask_turns where conversation_id = $1 order by position asc`,
    [conversationId],
  );
  return rows.map((r) => r.entry);
}

async function turnCount(): Promise<number> {
  const rows = await driver.query<{ n: string }>(
    `select count(*)::text as n from ask_turns where workspace_id = $1`,
    [ws],
  );
  return Number(rows[0]?.n ?? 0);
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('ask entry', 'https://shop.example')).workspace_id;
  strangerWs = (await db.createWorkspace('not mine')).workspace_id;
  owner = await seedPrincipal(db, 'entry-owner@example.com');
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

beforeEach(() => {
  calls = 0;
});

describe('the turn route records where the question started', () => {
  it('stores a valid label on the turn row', async () => {
    const res = (await (await post('/connect/ask/turn', { ws, question: 'what changed?', entry: 'nav' })).json()) as {
      conversation_id?: string;
    };
    expect(res.conversation_id).toBeTruthy();
    expect(await storedEntries(res.conversation_id!)).toEqual(['nav']);
  });

  it('stores NULL when the door did not say', async () => {
    const res = (await (await post('/connect/ask/turn', { ws, question: 'and now?' })).json()) as {
      conversation_id?: string;
    };
    expect(await storedEntries(res.conversation_id!)).toEqual([null]);
  });

  it('refuses a label that is not on the list, with no turn row and no model call', async () => {
    const before = await turnCount();
    const res = await post('/connect/ask/turn', { ws, question: 'hello', entry: 'dashboard' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error?: string }).error).toBe('bad_entry');
    expect(await turnCount()).toBe(before);
    expect(calls).toBe(0);
  });

  it('refuses `mcp` from a browser, with no turn row and no model call', async () => {
    const before = await turnCount();
    const res = await post('/connect/ask/turn', { ws, question: 'hello', entry: 'mcp' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error?: string }).error).toBe('bad_entry');
    expect(await turnCount()).toBe(before);
    expect(calls).toBe(0);
  });
});

describe('the day the app was opened', () => {
  const today = new Date().toISOString().slice(0, 10);

  it('records today for this workspace', async () => {
    const res = await post('/connect/ask/open', { ws });
    expect(res.status).toBe(200);
    expect(await readAppOpenDays(driver, ws)).toContain(today);
  });

  it('leaves exactly one row when called twice in the same day', async () => {
    await post('/connect/ask/open', { ws });
    await post('/connect/ask/open', { ws });
    const days = await readAppOpenDays(driver, ws);
    expect(days.filter((d) => d === today)).toHaveLength(1);
  });

  it('answers 404 for a workspace the caller does not belong to, and writes nothing', async () => {
    const res = await post('/connect/ask/open', { ws: strangerWs });
    expect(res.status).toBe(404);
    expect(await readAppOpenDays(driver, strangerWs)).toEqual([]);
  });

  it('answers 401 with no cookie', async () => {
    const res = await post('/connect/ask/open', { ws }, { 'content-type': 'application/json' });
    expect(res.status).toBe(401);
  });
});
