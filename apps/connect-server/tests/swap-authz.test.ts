import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PHASE 8c — the SWAPS family's role gate, and the two things a refusal must
 * never move.
 *
 * WHAT THE DAMAGE ACTUALLY IS, per action, because it is not the row:
 *   save    — puts words on the customer's live homepage, for a population the
 *             caller chose. This is the only write in this product whose effect
 *             is visible to the site's own visitors.
 *   enable  — the same, one press later.
 *   disable — takes a swap off the site.
 *   delete  — the same, permanently.
 *   pause   — THE MASTER SWITCH. Turns every swap on the site off at once, and
 *             leaves a page that looks perfectly normal.
 *
 * AND THE SECOND WITNESS, which is the one that matters here: `tracker_config`.
 * The rows are inert; what a visitor actually gets is the plan COMPILED into
 * that column and templated into `/tracker.js?k=`. A refusal that left the rows
 * alone but moved the compiled plan would still have changed the live site, so
 * every refusal below is checked against both.
 *
 * THE READ IS `member`: what a site shows which people is a fact about that
 * site, and a read-only person may see all of it. The room renders no control
 * for them, which is why it reads its role off this gate rather than guessing.
 *
 * NO `Origin` HEADER IS SENT ANYWHERE IN THIS FILE — see `authz-fixtures.ts`.
 * A 403 produced here is a membership refusal or it is nothing.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;

let owner: Principal;
let member: Principal;
let stranger: Principal;

const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });

const SWAP = {
  name: 'Returning people see Log in',
  page_kind: 'any',
  element_selector: '#cta',
  change_kind: 'text',
  change_value: 'Log in',
  audience: [{ t: 'seen_before', op: 'is', v: 'yes' }],
};

const rows = () =>
  driver.query<{ id: string; name: string; enabled: boolean }>(
    'select id, name, enabled from swaps where workspace_id = $1 order by created_at',
    [ws],
  );

/** WHAT THE SITE ACTUALLY SERVES. The rows are inert without this. */
const baked = () =>
  driver.query<{ tracker_config: unknown }>('select tracker_config from workspaces where id = $1', [ws]);

const both = async () => ({ rows: await rows(), baked: await baked(), paused: await pausedAt() });

const pausedAt = async () => {
  const [row] = await driver.query<{ swaps_paused_at: string | null }>(
    'select swaps_paused_at from workspaces where id = $1',
    [ws],
  );
  return row?.swaps_paused_at ?? null;
};

const makeSwap = async (): Promise<string> => {
  const res = await post('/connect/swaps', { ws, action: 'save', ...SWAP }, as(owner));
  expect(res.status, 'the fixture save failed, so nothing below tests what it says').toBe(200);
  return ((await res.json()) as { swap_id: string }).swap_id;
};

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
    env: AUTHZ_ENV,
    store: driver,
    fetchImpl: (async () => {
      throw new Error('no test in this file may reach the network');
    }) as unknown as typeof fetch,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  await driver.exec('delete from swaps where workspace_id = $1', [ws]);
  await driver.exec('update workspaces set swaps_paused_at = null, tracker_config = null where id = $1', [ws]);
});

interface MutatingRoute {
  name: string;
  setup: () => Promise<void>;
  send: (headers: Record<string, string>) => Promise<Response>;
  witness: () => Promise<unknown>;
}

let swapId = '';

const MUTATING: MutatingRoute[] = [
  {
    // THE ONLY WRITE IN THIS PRODUCT THAT CHANGES WHAT A VISITOR SEES.
    name: 'POST /connect/swaps (save)',
    setup: async () => {},
    send: (headers) => post('/connect/swaps', { ws, action: 'save', ...SWAP }, headers),
    witness: both,
  },
  {
    name: 'POST /connect/swaps (disable)',
    setup: async () => {
      swapId = await makeSwap();
    },
    send: (headers) => post('/connect/swaps', { ws, action: 'disable', id: swapId }, headers),
    witness: both,
  },
  {
    name: 'POST /connect/swaps (enable)',
    setup: async () => {
      swapId = await makeSwap();
      await post('/connect/swaps', { ws, action: 'disable', id: swapId }, as(owner));
    },
    send: (headers) => post('/connect/swaps', { ws, action: 'enable', id: swapId }, headers),
    witness: both,
  },
  {
    name: 'POST /connect/swaps (delete)',
    setup: async () => {
      swapId = await makeSwap();
    },
    send: (headers) => post('/connect/swaps', { ws, action: 'delete', id: swapId }, headers),
    witness: both,
  },
  {
    // THE MASTER SWITCH. One press takes every swap off the site.
    name: 'POST /connect/swaps (pause)',
    setup: async () => {
      await makeSwap();
    },
    send: (headers) => post('/connect/swaps', { ws, action: 'pause' }, headers),
    witness: both,
  },
];

for (const route of MUTATING) {
  describe(route.name, () => {
    it('refuses a NON-MEMBER with 403, and changes nothing the site serves', async () => {
      await route.setup();
      const before = await route.witness();
      expect((await route.send(as(stranger))).status).toBe(403);
      expect(await route.witness()).toEqual(before);
    });

    it('refuses a MEMBER with 403, and changes nothing the site serves', async () => {
      await route.setup();
      const before = await route.witness();
      expect((await route.send(as(member))).status).toBe(403);
      expect(await route.witness()).toEqual(before);
    });

    it('lets the OWNER through', async () => {
      await route.setup();
      expect((await route.send(as(owner))).status).toBe(200);
    });

    it('refuses an unauthenticated caller with 401, and changes nothing', async () => {
      await route.setup();
      const before = await route.witness();
      expect((await route.send(anonymous)).status).toBe(401);
      expect(await route.witness()).toEqual(before);
    });
  });
}

/**
 * THE SENTENCE A PERSON WOULD CARE ABOUT, said on its own rather than as a
 * deep-equal: after a refused request, this site still shows what its owner
 * chose, to the people the owner chose.
 */
describe('POST /connect/swaps — a refusal never changes a live page', () => {
  beforeEach(async () => {
    swapId = await makeSwap();
  });

  const stillLive = async () => {
    const [row] = await driver.query<{ tracker_config: { swaps?: { items?: unknown[] } } | null }>(
      'select tracker_config from workspaces where id = $1',
      [ws],
    );
    return (row?.tracker_config?.swaps?.items ?? []).length;
  };

  it('a MEMBER cannot take a swap off the site', async () => {
    expect((await post('/connect/swaps', { ws, action: 'disable', id: swapId }, as(member))).status).toBe(403);
    expect(await stillLive(), 'a read-only member changed what visitors see').toBe(1);
  });

  it('a NON-MEMBER cannot pull the master switch', async () => {
    expect((await post('/connect/swaps', { ws, action: 'pause' }, as(stranger))).status).toBe(403);
    expect(await stillLive(), 'a stranger turned off somebody else’s swaps').toBe(1);
  });

  it('THE CONTROL — the owner can, so the two above are the gate', async () => {
    expect((await post('/connect/swaps', { ws, action: 'pause' }, as(owner))).status).toBe(200);
    expect(await stillLive()).toBe(0);
    expect(await pausedAt()).not.toBeNull();
  });
});

describe('GET /connect/swaps — a read', () => {
  it('refuses a NON-MEMBER with 403', async () => {
    expect((await get(`/connect/swaps?ws=${ws}`, as(stranger))).status).toBe(403);
  });

  it('refuses an unauthenticated caller with 401', async () => {
    expect((await get(`/connect/swaps?ws=${ws}`, anonymous)).status).toBe(401);
  });

  it('lets a MEMBER read — what a site shows which people is a fact about that site', async () => {
    expect((await get(`/connect/swaps?ws=${ws}`, as(member))).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// What the route refuses that is not about who is asking
// ---------------------------------------------------------------------------

describe('POST /connect/swaps — the refusals, with the owner signed in', () => {
  it('hands back the price refusal as a SENTENCE, and writes no row', async () => {
    const res = await post(
      '/connect/swaps',
      { ws, action: 'save', ...SWAP, change_value: 'Now only $19' },
      as(owner),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; reason: string; field: string };
    expect(body.error).toBe('refused');
    expect(body.reason).toContain('price');
    expect(body.field).toBe('change');
    expect(await rows()).toHaveLength(0);
  });

  it('refuses a condition the tag cannot answer before the page draws', async () => {
    // Country is the one §10c.2 lists as "mostly" available and that nothing in
    // this product actually caches on the client. A stored rule naming it would
    // be a swap the room shows as live that can never once fire.
    const res = await post(
      '/connect/swaps',
      { ws, action: 'save', ...SWAP, audience: [{ t: 'country', op: 'is', v: 'AE' }] },
      as(owner),
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('unknown_term');
    expect(await rows()).toHaveLength(0);
  });

  it('refuses a page rule with nothing to match on', async () => {
    const res = await post(
      '/connect/swaps',
      { ws, action: 'save', ...SWAP, page_kind: 'prefix', page_value: '' },
      as(owner),
    );
    expect(res.status).toBe(400);
    expect(await rows()).toHaveLength(0);
  });

  it('the read tells the room the line the tag has to be installed as', async () => {
    const res = await get(`/connect/swaps?ws=${ws}`, as(owner));
    const body = (await res.json()) as { snippet: string | null; baked_items: number; baked_bytes: number };
    // The key, because the plan is baked into the served file; and NO `defer`,
    // because a deferred script runs after the page has already painted —
    // measured in packages/tracker/tests/swap-flicker.test.ts.
    expect(body.snippet).toMatch(/\/k\/pk_[A-Za-z0-9]+\/tracker\.js"/);
    expect(body.snippet).not.toContain('defer');
    expect(body.baked_items).toBe(0);
    expect(body.baked_bytes).toBe(0);
  });

  it('says what is actually in the tag, which is not always what is enabled', async () => {
    const id = await makeSwap();
    await post('/connect/swaps', { ws, action: 'pause' }, as(owner));
    const body = (await (await get(`/connect/swaps?ws=${ws}`, as(owner))).json()) as {
      swaps: Array<{ id: string; enabled: boolean; in_tag: boolean }>;
      paused_at: string | null;
    };
    const row = body.swaps.find((s) => s.id === id);
    // Enabled is what the owner asked for. `in_tag` is what is true. A room
    // that showed only the first would show a swap as live that is not.
    expect(row?.enabled).toBe(true);
    expect(row?.in_tag).toBe(false);
    expect(body.paused_at).not.toBeNull();
  });
});

/**
 * WHAT AN ABSENT FIELD MEANS, and why it is a security question rather than an
 * ergonomics one. `0140_swaps.sql`: "An empty array is everybody ... and is not
 * the same thing as a missing rule."
 */
describe('an absent audience', () => {
  it('does not widen a saved swap to every visitor', async () => {
    const id = await makeSwap();
    // The dashboard always sends `audience`. This is the API surface: a save
    // that simply omits the key used to replace the rule with `[]`, which the
    // engine reads as EVERYBODY, and compile it into the live tag before the
    // response returned.
    const res = await post(
      '/connect/swaps',
      { ws, action: 'save', ...SWAP, audience: undefined, id, change_value: 'Welcome back' },
      as(owner),
    );
    expect(res.status).toBe(200);

    const [row] = await driver.query<{ audience: unknown; change_value: string }>(
      'select audience, change_value from swaps where id = $1',
      [id],
    );
    expect(row?.change_value).toBe('Welcome back');
    expect(row?.audience).toEqual([{ t: 'seen_before', op: 'is', v: 'yes' }]);

    // And what the site actually serves still carries the rule.
    const config = (await baked())[0]?.tracker_config as { swaps: { items: Array<{ who: { all: unknown[] } }> } };
    expect(config.swaps.items[0]?.who.all).toEqual([{ t: 'seen_before', op: 'is', v: 'yes' }]);
  });

  it('is refused outright when there is no stored rule to leave alone', async () => {
    const res = await post('/connect/swaps', { ws, action: 'save', ...SWAP, audience: undefined }, as(owner));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; reason: string };
    expect(body.error).toBe('missing_audience');
    expect(body.reason).toContain('empty list');
    expect(await rows()).toHaveLength(0);
  });

  it('an explicitly stated empty list still means everybody, because it was stated', async () => {
    const res = await post('/connect/swaps', { ws, action: 'save', ...SWAP, audience: [] }, as(owner));
    expect(res.status).toBe(200);
    const [row] = await driver.query<{ audience: unknown }>('select audience from swaps where workspace_id = $1', [ws]);
    expect(row?.audience).toEqual([]);
  });
});
