import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, seedSentKeys, type Principal } from './authz-fixtures.ts';

/**
 * PHASE 2 — the FUNNEL family, plus the operator-schedule route that shares the
 * file.
 *
 * `docs/design/AUTHZ-INVENTORY.md` §1: `POST /connect/funnels` — "funnels/steps
 * create·rename·delete" — `🚨 NO CHECK`. A funnel is the workspace's own
 * definition of what counts as progress, so rewriting somebody else's steps
 * silently changes every number they are shown afterwards. Deleting one is
 * worse: the rows go, and no other surface can put them back.
 *
 * `POST /connect/operator/schedule` LIVES IN THIS FILE AND IS NOT A FUNNEL. It
 * writes an `operator_runs` row that the operator worker later claims and runs,
 * and an operator run spends money against the same daily ceiling Ask does. It
 * is treated as a mutating route in its own right below, with a witness on the
 * row it creates, because a stranger scheduling somebody else's report run is a
 * bill on their workspace.
 *
 * NO `Origin` HEADER IS SENT ANYWHERE IN THIS FILE — see `authz-fixtures.ts`.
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

const STEPS = [
  { eventKey: 'pageview', pathContains: '/pricing' },
  { eventKey: 'contact_click', pathContains: null },
];

/** Every funnel this workspace has, and every step under it. */
const funnelState = async () => ({
  funnels: await driver.query<{ id: string; name: string; kind: string; source: string }>(
    'select id, name, kind, source from funnels where workspace_id = $1 order by created_at, name',
    [ws],
  ),
  steps: await driver.query<{ id: string; funnel_id: string; position: number }>(
    `select s.id, s.funnel_id, s.position from stages s
       join funnels f on f.id = s.funnel_id
      where f.workspace_id = $1 order by s.funnel_id, s.position`,
    [ws],
  ),
});

/** The scheduled runs — a row here is a job the worker will pay for. */
const runState = () =>
  driver.query<{ id: string; run_type: string; status: string }>(
    'select id, run_type, status from operator_runs where workspace_id = $1 order by created_at',
    [ws],
  );

/** A funnel the owner made, for the actions that need one to exist. */
const makeFunnel = async (name: string): Promise<string> => {
  const res = await post('/connect/funnels', { ws, action: 'create', name, steps: STEPS }, as(owner));
  expect(res.status, 'the fixture create failed, so nothing below tests what it says').toBe(200);
  return ((await res.json()) as { funnel: { id: string } }).funnel.id;
};

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;
  await seedSentKeys(db, driver, ws);

  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  stranger = await seedPrincipal(db, 'stranger@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');

  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  // The seeded `stage_model` funnel stays: it is the workspace's own, it is
  // what `delete` is refused for, and removing it would change what the routes
  // are being asked to do.
  await driver.exec(`delete from funnels where workspace_id = $1 and kind <> 'stage_model'`, [ws]);
  await driver.exec('delete from operator_runs where workspace_id = $1', [ws]);
});

interface MutatingRoute {
  name: string;
  setup: () => Promise<void>;
  send: (headers: Record<string, string>) => Promise<Response>;
  /** The state a refusal must leave exactly as `setup` left it. */
  witness: () => Promise<unknown>;
}

/** Assigned in `setup`, read in `send`. */
let target = '';

const MUTATING: MutatingRoute[] = [
  {
    name: 'POST /connect/funnels (create)',
    setup: async () => {},
    send: (headers) =>
      post('/connect/funnels', { ws, action: 'create', name: 'Pricing to contact', steps: STEPS }, headers),
    witness: funnelState,
  },
  {
    name: 'POST /connect/funnels (rename)',
    setup: async () => {
      target = await makeFunnel('The original name');
    },
    send: (headers) =>
      post('/connect/funnels', { ws, action: 'rename', funnel_id: target, name: 'Renamed' }, headers),
    witness: funnelState,
  },
  {
    name: 'POST /connect/funnels (steps)',
    setup: async () => {
      target = await makeFunnel('Editable');
    },
    send: (headers) =>
      post(
        '/connect/funnels',
        { ws, action: 'steps', funnel_id: target, steps: [{ eventKey: 'pageview', pathContains: '/rewritten' }] },
        headers,
      ),
    witness: funnelState,
  },
  {
    name: 'POST /connect/funnels (accept)',
    setup: async () => {
      target = await makeFunnel('Suggested');
      // `source` is never taken from the client, so a suggestion is made here
      // rather than asked for — `accept` has nothing to do to an owner funnel.
      await driver.exec(`update funnels set source = 'suggested' where id = $1`, [target]);
    },
    send: (headers) => post('/connect/funnels', { ws, action: 'accept', funnel_id: target }, headers),
    witness: funnelState,
  },
  {
    // THE IRREVERSIBLE ONE. Nothing else in this service deletes a row the
    // owner authored.
    name: 'POST /connect/funnels (delete)',
    setup: async () => {
      target = await makeFunnel('Doomed');
    },
    send: (headers) => post('/connect/funnels', { ws, action: 'delete', funnel_id: target }, headers),
    witness: funnelState,
  },
  {
    name: 'POST /connect/operator/schedule',
    setup: async () => {},
    send: (headers) =>
      post('/connect/operator/schedule', { ws, run_type: 'seo_weekly_report' }, headers),
    witness: runState,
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
 * THE DELETE, SAID ON ITS OWN. A funnel and its steps are rows nothing else can
 * restore, so "writes nothing" is worth stating as "the rows are still there"
 * rather than only as a deep-equal on a witness.
 */
describe('POST /connect/funnels (delete) — the rows survive a refusal', () => {
  let id = '';
  beforeEach(async () => {
    id = await makeFunnel('Still here');
  });

  const remove = (headers: Record<string, string>) =>
    post('/connect/funnels', { ws, action: 'delete', funnel_id: id }, headers);

  const stillThere = async () =>
    (
      await driver.query<{ n: string }>('select count(*)::text as n from funnels where id = $1', [id])
    )[0]?.n;

  it('a NON-MEMBER deletes nothing', async () => {
    expect((await remove(as(stranger))).status).toBe(403);
    expect(await stillThere()).toBe('1');
  });

  it('a MEMBER deletes nothing', async () => {
    expect((await remove(as(member))).status).toBe(403);
    expect(await stillThere()).toBe('1');
  });

  it('the shared secret with no cookie deletes nothing', async () => {
    expect((await remove(as())).status).toBe(401);
    expect(await stillThere()).toBe('1');
  });

  it('THE CONTROL — the owner does delete it, so the three above are the gate', async () => {
    expect((await remove(as(owner))).status).toBe(200);
    expect(await stillThere()).toBe('0');
  });
});

/** Reads are a MEMBER right, as in the board family. */
describe('GET /connect/funnels — a read', () => {
  it('refuses a NON-MEMBER with 403', async () => {
    expect((await get(`/connect/funnels?ws=${ws}`, as(stranger))).status).toBe(403);
  });

  it('lets a MEMBER read', async () => {
    expect((await get(`/connect/funnels?ws=${ws}`, as(member))).status).toBe(200);
  });

  it('lets the OWNER read', async () => {
    expect((await get(`/connect/funnels?ws=${ws}`, as(owner))).status).toBe(200);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await get(`/connect/funnels?ws=${ws}`, as())).status).toBe(401);
  });
});

describe('GET /connect/funnels/suggest — a read', () => {
  it('refuses a NON-MEMBER with 403', async () => {
    expect((await get(`/connect/funnels/suggest?ws=${ws}`, as(stranger))).status).toBe(403);
  });

  it('lets a MEMBER read', async () => {
    expect((await get(`/connect/funnels/suggest?ws=${ws}`, as(member))).status).toBe(200);
  });

  it('lets the OWNER read', async () => {
    expect((await get(`/connect/funnels/suggest?ws=${ws}`, as(owner))).status).toBe(200);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await get(`/connect/funnels/suggest?ws=${ws}`, as())).status).toBe(401);
  });
});
