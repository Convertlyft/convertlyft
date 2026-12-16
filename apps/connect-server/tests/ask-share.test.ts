import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { ASK_ROUTE_PATHS } from '../lib/ask-routes.ts';
import { JWT_SECRET, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * SHARE ONE ANSWER BY LINK (DESIGN.md D7).
 *
 * `POST /connect/ask/share {ws, action:'create'|'revoke', id}` sets or clears
 * `ask_turns.share_token`. The owner gate comes BEFORE validation, like every
 * other Ask route; the SQL is scoped to the workspace and to a finished turn,
 * so a turn from another workspace is a 404 and a turn still streaming or
 * refused is a 409. CVL-388 S28 (owner grill Q26b): create answers 410
 * `switched_off` once those gates pass — no token is minted and no URL built —
 * and revoke still clears a stored token.
 */

const ENV = {
  // Ask is switched off unless the deployment says otherwise
  // (packages/db/src/ask-switch.ts); this suite exercises it switched on.
  CVL_ASK_ENABLED: '1',
  PREVIEW_BASE_URL: 'http://localhost:3000',
  OPENROUTER_API_KEY: 'test-key',
  SUPABASE_JWT_SECRET: JWT_SECRET,
  // A path on purpose: only the origin may reach the link.
  CONVERTLYFT_APP_URL: 'https://app.example/app/#/home',
};

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let otherWs: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;

const encoder = new TextEncoder();
const delta = (text: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}`;
const finish = (reason: string, cost: number) =>
  `data: ${JSON.stringify({ choices: [{ finish_reason: reason }], usage: { cost } })}`;

/** The stub model: routes to the install check, narrates one cited line. */
const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  if (body.stream !== true) {
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '{"tools":[{"name":"cvl_install_verify","args":{}}]}' } }], usage: { cost: 0.0001 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  const lines = [delta('The tag is sending: '), delta('{{install.installed}}.'), finish('stop', 0.002), 'data: [DONE]'];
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

const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

/** One finished, shareable turn in `ws`, as {conversation_id, turn_id}. */
async function finishedTurn(): Promise<{ conversation_id: string; turn_id: string }> {
  const res = await post('/connect/ask/turn', { ws, question: 'is the tag sending?' }, as(owner));
  const body = (await res.json()) as { status: string; conversation_id: string; turn_id: string };
  expect(body.status).toBe('ready');
  return body;
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('share', 'https://shop.example')).workspace_id;
  otherWs = (await db.createWorkspace('somebody else')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  await grant(db, otherWs, owner, 'owner');
  server = createConnectServer({ env: ENV, store: driver, fetchImpl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

describe('the gate', () => {
  it('is listed with the other Ask routes, two segments deep', () => {
    expect(ASK_ROUTE_PATHS).toContain('/connect/ask/share');
  });

  it('refuses a caller with no cookie, before reading the body', async () => {
    const res = await post('/connect/ask/share', { ws, action: 'create', id: 'garbage' }, anonymous);
    expect(res.status).toBe(401);
  });

  it('refuses a member: sharing is the owner\'s call', async () => {
    const { turn_id } = await finishedTurn();
    const res = await post('/connect/ask/share', { ws, action: 'create', id: turn_id }, as(member));
    expect(res.status).toBe(403);
  });

  it('refuses a missing workspace', async () => {
    expect((await post('/connect/ask/share', { action: 'create', id: 'x' }, as(owner))).status).toBe(400);
  });
});

describe('create and revoke', () => {
  it('create is switched off (CVL-388 S28): 410, no token, no URL, and the thread keeps no token', async () => {
    const { conversation_id, turn_id } = await finishedTurn();
    for (let i = 0; i < 2; i += 1) {
      const res = await post('/connect/ask/share', { ws, action: 'create', id: turn_id }, as(owner));
      expect(res.status).toBe(410);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.error).toBe('switched_off');
      expect(body).not.toHaveProperty('token');
      expect(body).not.toHaveProperty('url');
      expect(JSON.stringify(body)).not.toMatch(/\/s\/|app\.example|[A-Za-z0-9]{12}"/);
    }
    const thread = (await (
      await fetch(`${base}/connect/ask/thread?ws=${ws}&id=${conversation_id}`, { headers: as(owner) })
    ).json()) as { turns: Array<{ share_token: string | null }> };
    expect(thread.turns[0]?.share_token).toBeNull();
    const row = await driver.query<{ share_token: string | null }>('select share_token from ask_turns where id = $1', [turn_id]);
    expect(row[0]?.share_token).toBeNull();
  });

  it('revoke still clears a stored token, owner only, and the thread then shows none', async () => {
    const { conversation_id, turn_id } = await finishedTurn();
    // A token stored before 0389 (written straight to the row: nothing mints one any more).
    const stored = 'Ab3dE6fG9hJ2'; // a made-up 12-character link id, not a credential
    await driver.query(`update ask_turns set share_token = $2 where id = $1`, [turn_id, stored]);
    const before = (await (
      await fetch(`${base}/connect/ask/thread?ws=${ws}&id=${conversation_id}`, { headers: as(owner) })
    ).json()) as { turns: Array<{ share_token: string | null }> };
    expect(before.turns[0]?.share_token).toBe('Ab3dE6fG9hJ2');

    expect((await post('/connect/ask/share', { ws, action: 'revoke', id: turn_id }, as(member))).status).toBe(403);
    expect((await post('/connect/ask/share', { ws: otherWs, action: 'revoke', id: turn_id }, as(owner))).status).toBe(404);
    const kept = await driver.query<{ share_token: string | null }>('select share_token from ask_turns where id = $1', [turn_id]);
    expect(kept[0]?.share_token).toBe('Ab3dE6fG9hJ2');

    const revoked = await post('/connect/ask/share', { ws, action: 'revoke', id: turn_id }, as(owner));
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toEqual({ revoked: true });
    const after = (await (
      await fetch(`${base}/connect/ask/thread?ws=${ws}&id=${conversation_id}`, { headers: as(owner) })
    ).json()) as { turns: Array<{ share_token: string | null }> };
    expect(after.turns[0]?.share_token).toBeNull();
  });

  it('answers 404 for a turn of another workspace, even one the caller owns elsewhere', async () => {
    const { turn_id } = await finishedTurn();
    const res = await post('/connect/ask/share', { ws: otherWs, action: 'create', id: turn_id }, as(owner));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'no_such_turn' });
    const missing = await post('/connect/ask/share', { ws, action: 'revoke', id: '00000000-0000-4000-8000-000000000000' }, as(owner));
    expect(missing.status).toBe(404);
  });

  it('answers 409 for a turn that is not finished', async () => {
    const { turn_id } = await finishedTurn();
    await driver.query(`update ask_turns set status = 'refused', share_token = null where id = $1`, [turn_id]);
    const res = await post('/connect/ask/share', { ws, action: 'create', id: turn_id }, as(owner));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'not_ready' });
  });

  it('answers 400 for an action it does not have, or a malformed id', async () => {
    const { turn_id } = await finishedTurn();
    const bad = await post('/connect/ask/share', { ws, action: 'rotate', id: turn_id }, as(owner));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'bad_action' });
    expect((await post('/connect/ask/share', { ws, action: 'create', id: 'nope' }, as(owner))).status).toBe(400);
  });
});
