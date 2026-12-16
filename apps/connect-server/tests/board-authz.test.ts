import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import {
  AUTHZ_ENV,
  accountCookie,
  anonymous,
  as,
  grant,
  hs256Token,
  seedPrincipal,
  type Principal,
} from './authz-fixtures.ts';

/**
 * PHASE 2 — the board family, proven end to end.
 *
 * `docs/design/AUTHZ-INVENTORY.md` §1: every mutating route in this service has
 * no membership check whatsoever, and two of the board's routes are worse than
 * unchecked — `GET /connect/board?scope=all` takes no `ws` AT ALL and returns
 * every ticket in every workspace, and `POST /connect/board/order` lets each
 * array element name its OWN `ws`, so one request spans arbitrary workspaces.
 * A per-request check covers neither; both need a per-row check.
 *
 * THE THREE CASES, for every mutating route, named individually below:
 *   a non-member is refused 403 · a member is refused 403 · an owner succeeds.
 * Plus the case that comes before all three: an owner TOKEN is not an identity,
 * so a request carrying the shared secret and no account cookie is 401.
 *
 * NO `Origin` HEADER IS SENT ANYWHERE IN THIS FILE — see `authz-fixtures.ts`.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let wsA: string;
let wsB: string;
let server: Server;
let base: string;

/** The four principals the three cases are made of. */
let owner: Principal; // owner of wsA
let member: Principal; // member (read-only) of wsA
let stranger: Principal; // a real account, a member of nothing
let ownerB: Principal; // owner of wsB and of nothing else

const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });

const KEY = 'friction:rage:/pricing';

const seedInsight = (ws: string, stableKey = KEY) =>
  driver.exec(
    `insert into insights (workspace_id, rule_id, stable_key, subject_kind, subject, surface,
        severity, title, body, status)
     values ($1, 'friction.rage', $2, 'page', '/pricing', 'friction', 'warn',
        'Rage clicks on /pricing', 'People clicked the same spot repeatedly.', 'open')`,
    [ws, stableKey],
  );

const ticketBody = (ws: string, ref = 'm1', title = 'A card') => ({
  ws,
  source: 'manual',
  ref,
  title,
});

const insightStatus = async (ws: string) =>
  (
    await driver.query<{ status: string }>(
      'select status from insights where workspace_id = $1 and stable_key = $2',
      [ws, KEY],
    )
  )[0]?.status;

const ticketRow = async (ws: string, ref: string) =>
  (
    await driver.query<{ status: string; sort_order: number; title: string }>(
      'select status, sort_order, title from board_items where workspace_id = $1 and source = $2 and ref = $3',
      [ws, 'manual', ref],
    )
  )[0];

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  wsA = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;
  wsB = (await db.createWorkspace('somebody else', 'https://b.example')).workspace_id;

  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  stranger = await seedPrincipal(db, 'stranger@example.com');
  ownerB = await seedPrincipal(db, 'owner-b@example.com');
  await grant(db, wsA, owner, 'owner');
  await grant(db, wsA, member, 'member');
  await grant(db, wsB, ownerB, 'owner');

  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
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

/**
 * One mutating route, with everything the three cases need: how to call it,
 * what has to exist first for the owner's 200 to be a real one, and a witness
 * that says whether a refusal wrote anything anyway.
 */
interface MutatingRoute {
  name: string;
  /** Preconditions, as the owner — never part of what is under test. */
  setup: () => Promise<void>;
  send: (headers: Record<string, string>) => Promise<Response>;
  /** The state a refusal must leave exactly as `setup` left it. */
  witness: () => Promise<unknown>;
}

const MUTATING: MutatingRoute[] = [
  {
    name: 'POST /connect/insights/mark',
    setup: async () => {
      await seedInsight(wsA);
    },
    send: (headers) =>
      post('/connect/insights/mark', { ws: wsA, stableKey: KEY, status: 'ignored' }, headers),
    witness: () => insightStatus(wsA),
  },
  {
    // #5 (0271): [Unmute] undoes the owner's own hiding, so it takes the same right as marking.
    name: 'POST /connect/insights/unmute',
    setup: async () => {
      await driver.exec(
        `insert into insight_rule_stats (workspace_id, rule_id, fired, ignored, muted, muted_reason)
         values ($1, 'friction.rage', 10, 9, true, 'hidden') on conflict (workspace_id, rule_id) do update set muted = true`,
        [wsA],
      );
    },
    send: (headers) => post('/connect/insights/unmute', { ws: wsA, ruleId: 'friction.rage' }, headers),
    witness: async () =>
      (
        await driver.query<{ muted: boolean }>(
          "select muted from insight_rule_stats where workspace_id = $1 and rule_id = 'friction.rage'",
          [wsA],
        )
      )[0]?.muted,
  },
  {
    name: 'POST /connect/board',
    setup: async () => {},
    send: (headers) => post('/connect/board', ticketBody(wsA), headers),
    witness: () => ticketRow(wsA, 'm1'),
  },
  {
    name: 'POST /connect/board/status',
    setup: async () => {
      await post('/connect/board', ticketBody(wsA), as(owner));
    },
    send: (headers) =>
      post(
        '/connect/board/status',
        { ws: wsA, source: 'manual', ref: 'm1', status: 'completed' },
        headers,
      ),
    witness: () => ticketRow(wsA, 'm1'),
  },
  {
    name: 'POST /connect/board/order',
    setup: async () => {
      await post('/connect/board', ticketBody(wsA, 'm1', 'first'), as(owner));
      await post('/connect/board', ticketBody(wsA, 'm2', 'second'), as(owner));
    },
    send: (headers) =>
      post(
        '/connect/board/order',
        {
          items: [
            { ws: wsA, source: 'manual', ref: 'm2' },
            { ws: wsA, source: 'manual', ref: 'm1' },
          ],
        },
        headers,
      ),
    witness: async () => [
      (await ticketRow(wsA, 'm1'))?.sort_order,
      (await ticketRow(wsA, 'm2'))?.sort_order,
    ],
  },
];

for (const route of MUTATING) {
  describe(route.name, () => {
    it('refuses a NON-MEMBER with 403, and writes nothing', async () => {
      await route.setup();
      const before = await route.witness();
      expect((await route.send(as(stranger))).status).toBe(403);
      expect(await route.witness()).toEqual(before);
    });

    it('refuses a MEMBER with 403, and writes nothing', async () => {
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
 * A COOKIE IS NOT AN IDENTITY EITHER — the signature is. These three would all
 * pass a check that only looked for the cookie's presence, or that decoded the
 * claims without verifying them, which is the shape this kind of gate is
 * usually got wrong in.
 */
describe('the cookie is verified, not merely read', () => {
  const owned = () => ({ ws: wsA, source: 'manual', ref: 'm1', title: 'A card' });

  it('refuses a cookie signed with the wrong secret — 401, not 403', async () => {
    const forged = `__Host-cvl_account=${hs256Token(
      { sub: owner.userId, email: owner.email, exp: Math.floor(Date.now() / 1000) + 3600 },
      'not-the-secret',
    )}`;
    const headers = { ...as(), cookie: forged };
    expect((await post('/connect/board', owned(), headers)).status).toBe(401);
  });

  it('refuses an expired cookie for a real owner', async () => {
    const stale = accountCookie(owner.userId, owner.email, { exp: Math.floor(Date.now() / 1000) - 1 });
    expect((await post('/connect/board', owned(), { ...as(), cookie: stale })).status).toBe(401);
  });

  it('refuses a well-formed cookie naming an account that holds no membership', async () => {
    // Correctly signed, unexpired, and simply not a member of anything.
    const ghost = accountCookie('00000000-0000-4000-8000-0000000000ff', 'ghost@example.com');
    expect((await post('/connect/board', owned(), { ...as(), cookie: ghost })).status).toBe(403);
  });
});

describe('GET /connect/board?ws= — reads are a member right, not an owner one', () => {
  it('refuses a NON-MEMBER with 403', async () => {
    expect((await get(`/connect/board?ws=${wsA}`, as(stranger))).status).toBe(403);
  });

  it('lets a MEMBER read', async () => {
    expect((await get(`/connect/board?ws=${wsA}`, as(member))).status).toBe(200);
  });

  it('lets the OWNER read', async () => {
    expect((await get(`/connect/board?ws=${wsA}`, as(owner))).status).toBe(200);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await get(`/connect/board?ws=${wsA}`, as())).status).toBe(401);
  });
});

describe('GET /connect/board/activity?ws= — same three cases', () => {
  it('refuses a NON-MEMBER with 403', async () => {
    expect((await get(`/connect/board/activity?ws=${wsA}`, as(stranger))).status).toBe(403);
  });

  it('lets a MEMBER read', async () => {
    expect((await get(`/connect/board/activity?ws=${wsA}`, as(member))).status).toBe(200);
  });

  it('lets the OWNER read', async () => {
    expect((await get(`/connect/board/activity?ws=${wsA}`, as(owner))).status).toBe(200);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await get(`/connect/board/activity?ws=${wsA}`, as())).status).toBe(401);
  });
});

/**
 * CROSS-TENANT 1 — `scope=all` names no workspace at all, so there is nothing
 * for a per-request check to check. The refusal has to be per ROW: the caller
 * sees the tickets of the workspaces they are a member of and no others.
 */
describe('GET /connect/board?scope=all — a per-row check, because there is no ws to check', () => {
  beforeEach(async () => {
    await post('/connect/board', ticketBody(wsA, 'a1', 'A card in A'), as(owner));
    await post('/connect/board', ticketBody(wsB, 'b1', 'A card in B'), as(ownerB));
  });

  const refs = async (headers: Record<string, string>) => {
    const res = await get('/connect/board?scope=all', headers);
    expect(res.status).toBe(200);
    return ((await res.json()) as { items: Array<{ ref: string }> }).items.map((i) => i.ref).sort();
  };

  it('never shows the owner of A a ticket belonging to B', async () => {
    expect(await refs(as(owner))).toEqual(['a1']);
  });

  it('never shows the owner of B a ticket belonging to A', async () => {
    expect(await refs(as(ownerB))).toEqual(['b1']);
  });

  it('shows a member of A the tickets of A', async () => {
    expect(await refs(as(member))).toEqual(['a1']);
  });

  it('shows a member of NOTHING nothing at all', async () => {
    expect(await refs(as(stranger))).toEqual([]);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await get('/connect/board?scope=all', as())).status).toBe(401);
  });
});

describe('GET /connect/board/activity?scope=all — the same hole, the same per-row fix', () => {
  beforeEach(async () => {
    await post('/connect/board', ticketBody(wsA, 'a1', 'A card in A'), as(owner));
    await post('/connect/board', ticketBody(wsB, 'b1', 'A card in B'), as(ownerB));
  });

  const workspaces = async (headers: Record<string, string>) => {
    const res = await get('/connect/board/activity?scope=all', headers);
    expect(res.status).toBe(200);
    const items = ((await res.json()) as { items: Array<{ ws: string }> }).items;
    return [...new Set(items.map((i) => i.ws))].sort();
  };

  it('never shows the owner of A activity belonging to B', async () => {
    expect(await workspaces(as(owner))).toEqual([wsA]);
  });

  it('shows a member of NOTHING nothing at all', async () => {
    expect(await workspaces(as(stranger))).toEqual([]);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await get('/connect/board/activity?scope=all', as())).status).toBe(401);
  });
});

/**
 * CROSS-TENANT 2 — `board/order` lets EACH ARRAY ELEMENT name its own `ws`.
 * One request therefore spans arbitrary workspaces, and a check on "the
 * request's workspace" has no workspace to be about. Every distinct `ws` in the
 * payload has to pass on its own, and one failure must move nothing at all.
 */
describe('POST /connect/board/order — every element names its own ws', () => {
  beforeEach(async () => {
    await post('/connect/board', ticketBody(wsA, 'a1', 'first in A'), as(owner));
    await post('/connect/board', ticketBody(wsA, 'a2', 'second in A'), as(owner));
    await post('/connect/board', ticketBody(wsB, 'b1', 'first in B'), as(ownerB));
  });

  const order = async () => [
    (await ticketRow(wsA, 'a1'))?.sort_order,
    (await ticketRow(wsA, 'a2'))?.sort_order,
    (await ticketRow(wsB, 'b1'))?.sort_order,
  ];

  // FUNCTIONS, not constants: `wsA` and `wsB` are assigned in `beforeAll`, and
  // a `const` in a describe body is evaluated at COLLECTION time — when both
  // are still undefined, which the route reads as `bad_items` and answers 400.
  // A 400 would pass a "not 200" assertion while proving nothing.
  const mixed = () => ({
    items: [
      { ws: wsB, source: 'manual', ref: 'b1' },
      { ws: wsA, source: 'manual', ref: 'a1' },
      { ws: wsA, source: 'manual', ref: 'a2' },
    ],
  });

  const aOnly = () => ({
    items: [
      { ws: wsA, source: 'manual', ref: 'a2' },
      { ws: wsA, source: 'manual', ref: 'a1' },
    ],
  });

  it('refuses the owner of A a request that also names B — 403, nothing moved', async () => {
    const before = await order();
    expect((await post('/connect/board/order', mixed(), as(owner))).status).toBe(403);
    expect(await order()).toEqual(before);
  });

  it('refuses the owner of B a request that also names A — 403, nothing moved', async () => {
    const before = await order();
    expect((await post('/connect/board/order', mixed(), as(ownerB))).status).toBe(403);
    expect(await order()).toEqual(before);
  });

  it('refuses a member of A even for A alone — 403, nothing moved', async () => {
    const before = await order();
    expect((await post('/connect/board/order', aOnly(), as(member))).status).toBe(403);
    expect(await order()).toEqual(before);
  });

  it('lets the owner of A reorder A alone', async () => {
    const res = await post('/connect/board/order', aOnly(), as(owner));
    expect(res.status).toBe(200);
    expect((await res.json()) as { moved: number }).toMatchObject({ moved: 2 });
  });
});
