import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { openConversation } from '../lib/ask-store.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PHASE 2 — the ASK family.
 *
 * `docs/design/AUTHZ-INVENTORY.md` §1 lists `POST /connect/ask/turn` as the
 * route that **spends money on models**, with `🚨 NO CHECK`. So the refusal
 * here is not only about rows: it has to happen BEFORE the first outbound call,
 * or a stranger's refused question still costs the workspace real money against
 * its own daily ceiling. `modelCalls` is in every witness for exactly that
 * reason, and `OPENROUTER_API_KEY` is set in this suite's env so the spend path
 * is genuinely reachable — a refusal proved with no key configured proves
 * nothing.
 *
 * THE THREE CASES, for every mutating route: a non-member is refused 403 · a
 * member is refused 403 · an owner succeeds. Plus the case that comes before
 * all three: the shared secret with no account cookie is 401 — a token is not
 * an identity.
 *
 * ASK IS OWNER-ONLY, READS INCLUDED, and that is a deliberate departure from
 * the board family's "reads are a member right". Two reasons, both written
 * down rather than inferred: `docs/DESIGN.md` §7.2 lists **Ask** and
 * **billing** under `owner`, and `GET /connect/ask/list` returns the day's
 * spend and the workspace's cost ceiling. It is also what production already
 * did: `staging/api/connect/[provider].mjs` injected `X-Owner-Token` only for
 * the owner's own email, so every other member reached a 401. Gating these reads
 * at `member` would WIDEN access as a side effect of an authorization rollout,
 * which is the one thing this phase must not do — and that is still true now the
 * wrapper injects nothing at all.
 *
 * NO `Origin` HEADER IS SENT ANYWHERE IN THIS FILE — see `authz-fixtures.ts`.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;

let owner: Principal; // owner of ws
let member: Principal; // member (read-only) of ws
let stranger: Principal; // a real account, a member of nothing

/** Every outbound call the stubbed model transport saw. THE SPEND COUNTER. */
let calls: Array<{ stream: boolean }> = [];

const encoder = new TextEncoder();
const delta = (text: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}`;
const finish = (reason: string, cost: number) =>
  `data: ${JSON.stringify({ choices: [{ finish_reason: reason }], usage: { cost } })}`;

/**
 * A model that costs money. The routing call picks no readings and the
 * narration call answers in words with no numeral of its own, so a turn the
 * owner is entitled to make completes — and every call it makes is counted.
 */
const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  calls.push({ stream: body.stream === true });
  if (body.stream !== true) {
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '{"tools":[]}' } }], usage: { cost: 0.0001 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  const lines = [delta('The tag is sending on every page we could reach.'), finish('stop', 0.002), 'data: [DONE]'];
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
const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });

/** The thread rows this workspace holds, and what the model cost to make them. */
const conversations = () =>
  driver.query<{ id: string; title: string; archived: boolean }>(
    'select id, title, archived from ask_conversations where workspace_id = $1 order by created_at',
    [ws],
  );
const turnCount = async () =>
  Number(
    (await driver.query<{ n: string }>('select count(*)::text as n from ask_turns where workspace_id = $1', [ws]))[0]
      ?.n ?? '0',
  );

/** What a refusal must leave alone: the threads, the turns, AND the spend. */
const askState = async () => ({
  modelCalls: calls.length,
  conversations: await conversations(),
  turns: await turnCount(),
});

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;

  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  stranger = await seedPrincipal(db, 'stranger@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');

  server = createConnectServer({
    // The key is SET on purpose: without it `executeTurn` short-circuits to the
    // deterministic lane and spends nothing, so "refused before any spend"
    // would be true of every caller and would prove nothing about the gate.
    // CVL_ASK_ENABLED: Ask is off by default (ask-switch.ts); these are its refusals with it on.
    env: { ...AUTHZ_ENV, OPENROUTER_API_KEY: 'test-key', CVL_ASK_ENABLED: '1' },
    store: driver,
    fetchImpl,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  await driver.exec('delete from ask_turns');
  await driver.exec('delete from ask_conversations');
  calls = [];
});

interface MutatingRoute {
  name: string;
  setup: () => Promise<void>;
  send: (headers: Record<string, string>) => Promise<Response>;
  /** The state a refusal must leave exactly as `setup` left it. */
  witness: () => Promise<unknown>;
}

/** Assigned in `setup`, read in `send` — a thread the action needs to exist. */
let thread = '';

const MUTATING: MutatingRoute[] = [
  {
    // THE EXPENSIVE ONE. Two model calls per turn, billed against the
    // workspace's own daily ceiling.
    name: 'POST /connect/ask/turn',
    setup: async () => {},
    send: (headers) => post('/connect/ask/turn', { ws, question: 'is the tag sending?' }, headers),
    witness: askState,
  },
  {
    name: 'POST /connect/ask/manage (rename)',
    setup: async () => {
      thread = await openConversation(driver, ws, 'the original title');
    },
    send: (headers) => post('/connect/ask/manage', { ws, action: 'rename', id: thread, title: 'renamed' }, headers),
    witness: askState,
  },
  {
    name: 'POST /connect/ask/manage (archive)',
    setup: async () => {
      thread = await openConversation(driver, ws, 'a thread to archive');
    },
    send: (headers) => post('/connect/ask/manage', { ws, action: 'archive', id: thread }, headers),
    witness: askState,
  },
  {
    name: 'POST /connect/ask/manage (record)',
    setup: async () => {},
    send: (headers) =>
      post('/connect/ask/manage', { ws, action: 'record', question: 'what changed?', answer: 'nothing did.' }, headers),
    witness: askState,
  },
];

for (const route of MUTATING) {
  describe(route.name, () => {
    it('refuses a NON-MEMBER with 403, and writes nothing — and spends nothing', async () => {
      await route.setup();
      const before = await route.witness();
      expect((await route.send(as(stranger))).status).toBe(403);
      expect(await route.witness()).toEqual(before);
    });

    it('refuses a MEMBER with 403, and writes nothing — and spends nothing', async () => {
      await route.setup();
      const before = await route.witness();
      expect((await route.send(as(member))).status).toBe(403);
      expect(await route.witness()).toEqual(before);
    });

    it('lets the OWNER through', async () => {
      await route.setup();
      expect((await route.send(as(owner))).status).toBe(200);
    });

    it('refuses the shared secret alone with 401 — a token is not an identity', async () => {
      await route.setup();
      const before = await route.witness();
      expect((await route.send(as())).status).toBe(401);
      expect(await route.witness()).toEqual(before);
    });

    it('still refuses an unauthenticated caller with 401', async () => {
      await route.setup();
      expect((await route.send(anonymous)).status).toBe(401);
    });
  });
}

/**
 * THE MONEY, SAID ON ITS OWN. The table above proves a refusal changes no
 * state; this proves the refusal happened BEFORE the first outbound call, which
 * is a different claim and the one that matters for a route with a bill
 * attached. `modelCalls` is asserted at zero against a server that DOES have a
 * key and WOULD have spent — the owner case below is the control.
 */
describe('POST /connect/ask/turn — the refusal lands before any spend', () => {
  const ask = (headers: Record<string, string>) =>
    post('/connect/ask/turn', { ws, question: 'how are we doing?' }, headers);

  it('a NON-MEMBER never reaches the model', async () => {
    expect((await ask(as(stranger))).status).toBe(403);
    expect(calls.length, 'a model was called for a non-member').toBe(0);
  });

  it('a MEMBER never reaches the model', async () => {
    expect((await ask(as(member))).status).toBe(403);
    expect(calls.length, 'a model was called for a read-only member').toBe(0);
  });

  it('the shared secret with no cookie never reaches the model', async () => {
    expect((await ask(as())).status).toBe(401);
    expect(calls.length, 'a model was called for a caller with no identity').toBe(0);
  });

  it('THE CONTROL — the owner does reach the model, so the zero above means something', async () => {
    expect((await ask(as(owner))).status).toBe(200);
    expect(calls.length, 'the owner did not reach the model, so this suite proves nothing').toBeGreaterThan(0);
  });
});

/**
 * THE READS. Owner-only, unlike the board's — see the file header. The member
 * case is the one worth naming: it is the only place in this service where a
 * `member` is refused a GET, and it is refused because Ask is owner work and
 * `/ask/list` carries the spend ledger.
 */
describe('GET /connect/ask/list — Ask is owner work, reads included', () => {
  it('refuses a NON-MEMBER with 403', async () => {
    expect((await get(`/connect/ask/list?ws=${ws}`, as(stranger))).status).toBe(403);
  });

  it('refuses a MEMBER with 403 — the spend ledger is not a member right', async () => {
    expect((await get(`/connect/ask/list?ws=${ws}`, as(member))).status).toBe(403);
  });

  it('lets the OWNER read', async () => {
    expect((await get(`/connect/ask/list?ws=${ws}`, as(owner))).status).toBe(200);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await get(`/connect/ask/list?ws=${ws}`, as())).status).toBe(401);
  });
});

describe('GET /connect/ask/thread — same three cases', () => {
  let id = '';
  beforeEach(async () => {
    id = await openConversation(driver, ws, 'a thread');
  });

  it('refuses a NON-MEMBER with 403', async () => {
    expect((await get(`/connect/ask/thread?ws=${ws}&id=${id}`, as(stranger))).status).toBe(403);
  });

  it('refuses a MEMBER with 403', async () => {
    expect((await get(`/connect/ask/thread?ws=${ws}&id=${id}`, as(member))).status).toBe(403);
  });

  it('lets the OWNER read', async () => {
    expect((await get(`/connect/ask/thread?ws=${ws}&id=${id}`, as(owner))).status).toBe(200);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await get(`/connect/ask/thread?ws=${ws}&id=${id}`, as())).status).toBe(401);
  });
});
