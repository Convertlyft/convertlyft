import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { upsertDestination } from '../../../packages/db/src/destination-store.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PHASE 8b — the DESTINATIONS family's role gate.
 *
 * SEVEN MUTATING ACTIONS ON ONE ROUTE, AND THEY ARE NAMED INDIVIDUALLY rather
 * than folded into "POST /connect/destinations", for the reason
 * `alert-authz.test.ts` gives about its own five: they are one route and seven
 * different things to be able to do to somebody else's site.
 *
 * WHAT THE DAMAGE ACTUALLY IS, per action, because it is not the row:
 *   add            — sends this workspace's findings (page names, rates, what
 *                    is broken) to an address the caller chose. It is the only
 *                    write in this product that moves data OUT.
 *   set_threshold  — "everything" turns somebody's channel into a firehose,
 *                    which is how a channel gets muted and stays muted.
 *   disable        — THE SILENCE. Stops a workspace being told its site broke,
 *                    and leaves a page that looks perfectly normal. Same shape
 *                    as `alert-routes.ts`'s disable, and the same reason it is
 *                    owner-only.
 *   remove         — the silence, permanently, and takes the log with it.
 *   test / send    — makes this service post to an address, on demand. An
 *                    unchecked one is an outbound request somebody else chose.
 *
 * THE READ IS `member`, deliberately: where a site's findings go is a fact
 * about that site, and a read-only person may see it. They are shown no switch,
 * which is why the room reads its role off this gate rather than guessing.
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

/** Every destination this workspace has, and everything about it that decides
 *  whether the owner's findings leave the building. */
const state = () =>
  driver.query<{
    id: string;
    kind: string;
    label: string;
    severity_threshold: string;
    enabled: boolean;
  }>(
    `select id, kind, label, severity_threshold, enabled
       from destinations where workspace_id = $1 order by created_at`,
    [ws],
  );

/** Every attempt. A refused request must leave this untouched too — an
 *  unchecked `test` is an outbound request a stranger chose to make. */
const attempts = () =>
  driver.query<{ outcome: string; because: string }>(
    'select outcome, because from destination_deliveries where workspace_id = $1',
    [ws],
  );

const both = async () => ({ destinations: await state(), attempts: await attempts() });

/** A destination the owner added, for the six actions that need one. */
const makeDestination = async (): Promise<string> => {
  const res = await post(
    '/connect/destinations',
    { ws, action: 'add', kind: 'telegram', label: 'Telegram' },
    as(owner),
  );
  expect(res.status, 'the fixture add failed, so nothing below tests what it says').toBe(200);
  return ((await res.json()) as { destination_id: string }).destination_id;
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
    // Nothing in this file is allowed to reach the network. A transport that
    // fired would make a refusal test pass for the wrong reason.
    fetchImpl: (async () => {
      throw new Error('no test in this file may reach the network');
    }) as unknown as typeof fetch,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  await driver.exec('delete from destinations where workspace_id = $1', [ws]);
});

interface MutatingRoute {
  name: string;
  setup: () => Promise<void>;
  send: (headers: Record<string, string>) => Promise<Response>;
  /** The state a refusal must leave exactly as `setup` left it. */
  witness: () => Promise<unknown>;
  /** Some actions cannot succeed here without a credential or a network. Their
   *  owner case asserts NOT-a-refusal rather than 200 — see the loop. */
  ownerStatus?: number[];
}

/** Assigned in `setup`, read in `send`. */
let destination = '';

const MUTATING: MutatingRoute[] = [
  {
    // THE ONLY WRITE IN THIS PRODUCT THAT MOVES DATA OUT.
    name: 'POST /connect/destinations (add)',
    setup: async () => {},
    send: (headers) =>
      post('/connect/destinations', { ws, action: 'add', kind: 'telegram', label: 'Telegram' }, headers),
    witness: both,
  },
  {
    name: 'POST /connect/destinations (set_threshold)',
    setup: async () => {
      destination = await makeDestination();
    },
    send: (headers) =>
      post(
        '/connect/destinations',
        { ws, action: 'set_threshold', destination_id: destination, severity_threshold: 'everything' },
        headers,
      ),
    witness: both,
  },
  {
    // THE SILENCE. A switched-off destination stops a workspace hearing that
    // its site broke, and the page it leaves behind looks perfectly normal.
    name: 'POST /connect/destinations (disable)',
    setup: async () => {
      destination = await makeDestination();
    },
    send: (headers) =>
      post('/connect/destinations', { ws, action: 'disable', destination_id: destination }, headers),
    witness: both,
  },
  {
    name: 'POST /connect/destinations (enable)',
    setup: async () => {
      destination = await makeDestination();
      await post(
        '/connect/destinations',
        { ws, action: 'disable', destination_id: destination },
        as(owner),
      );
    },
    send: (headers) =>
      post('/connect/destinations', { ws, action: 'enable', destination_id: destination }, headers),
    witness: both,
  },
  {
    name: 'POST /connect/destinations (remove)',
    setup: async () => {
      destination = await makeDestination();
    },
    send: (headers) =>
      post('/connect/destinations', { ws, action: 'remove', destination_id: destination }, headers),
    witness: both,
  },
  {
    // An unchecked `test` is an outbound request a stranger chose to make, from
    // our server, at an address of their choosing.
    name: 'POST /connect/destinations (test)',
    setup: async () => {
      destination = await makeDestination();
    },
    send: (headers) =>
      post('/connect/destinations', { ws, action: 'test', destination_id: destination }, headers),
    witness: both,
    // The owner reaches the transport, which has no Telegram credential here,
    // so the attempt is recorded as a failure and answered 200. That IS the
    // gate opening — what matters is that it is not 401 or 403.
    ownerStatus: [200],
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
      const status = (await route.send(as(owner))).status;
      expect(route.ownerStatus ?? [200]).toContain(status);
    });

    it('refuses an unauthenticated caller with 401, and writes nothing', async () => {
      await route.setup();
      const before = await route.witness();
      expect((await route.send(anonymous)).status).toBe(401);
      expect(await route.witness()).toEqual(before);
    });
  });
}

/**
 * THE SILENCE, SAID ON ITS OWN. "Writes nothing" is a deep-equal on a witness;
 * this is the sentence a person would actually care about — after a refused
 * request, this site's findings still go where the owner said they should.
 */
describe('POST /connect/destinations — a refusal never silences a destination', () => {
  let id = '';
  beforeEach(async () => {
    id = await makeDestination();
  });

  const stillSending = async () => {
    const [row] = await driver.query<{ enabled: boolean }>(
      'select enabled from destinations where id = $1',
      [id],
    );
    return row?.enabled === true;
  };

  it('a NON-MEMBER cannot switch it off', async () => {
    expect(
      (await post('/connect/destinations', { ws, action: 'disable', destination_id: id }, as(stranger)))
        .status,
    ).toBe(403);
    expect(await stillSending(), 'a non-member silenced a destination').toBe(true);
  });

  it('a MEMBER cannot switch it off', async () => {
    expect(
      (await post('/connect/destinations', { ws, action: 'disable', destination_id: id }, as(member)))
        .status,
    ).toBe(403);
    expect(await stillSending(), 'a read-only member silenced a destination').toBe(true);
  });

  it('a NON-MEMBER cannot remove it either', async () => {
    expect(
      (await post('/connect/destinations', { ws, action: 'remove', destination_id: id }, as(stranger)))
        .status,
    ).toBe(403);
    expect(await stillSending()).toBe(true);
  });

  it('THE CONTROL — the owner can, so the three above are the gate', async () => {
    expect(
      (await post('/connect/destinations', { ws, action: 'disable', destination_id: id }, as(owner)))
        .status,
    ).toBe(200);
    expect(await stillSending()).toBe(false);
  });
});

describe('GET /connect/destinations — a read', () => {
  it('refuses a NON-MEMBER with 403', async () => {
    expect((await get(`/connect/destinations?ws=${ws}`, as(stranger))).status).toBe(403);
  });

  it('lets a MEMBER read — where a site’s findings go is a fact about that site', async () => {
    expect((await get(`/connect/destinations?ws=${ws}`, as(member))).status).toBe(200);
  });

  it('lets the OWNER read', async () => {
    expect((await get(`/connect/destinations?ws=${ws}`, as(owner))).status).toBe(200);
  });

  it('refuses an unauthenticated caller with 401', async () => {
    expect((await get(`/connect/destinations?ws=${ws}`, anonymous)).status).toBe(401);
  });

  it('NEVER LEAKS ANOTHER WORKSPACE’S DESTINATIONS through a well-formed request', async () => {
    // The refusal is the gate; this is the second lock — every store query is
    // scoped by `workspace_id` in its own `where` clause.
    const other = (await db.createWorkspace('somebody else')).workspace_id;
    await grant(db, other, stranger, 'owner');
    await post(
      '/connect/destinations',
      { ws: other, action: 'add', kind: 'telegram', label: 'theirs' },
      as(stranger),
    );
    const mine = (await (await get(`/connect/destinations?ws=${ws}`, as(owner))).json()) as {
      destinations: unknown[];
    };
    expect(mine.destinations).toHaveLength(0);
  });

  /**
   * A WEBHOOK ADDRESS IS A CAPABILITY — whoever holds a Zapier or Make path can
   * post into the owner's automation. A read-only member sees where findings go
   * (the host) and never the path; whoever could change the row sees all of it.
   */
  describe('the webhook address', () => {
    const URL_IN_FULL = 'https://hooks.zapier.com/hooks/catch/123/secretpath/';
    const webhookConfig = async (who: Principal) => {
      await upsertDestination(driver, {
        workspaceId: ws,
        kind: 'webhook',
        label: 'Zap',
        config: { url: URL_IN_FULL },
        targetKey: 'fixture-webhook',
      });
      const body = (await (await get(`/connect/destinations?ws=${ws}`, as(who))).json()) as {
        destinations: { config: { url?: string } }[];
      };
      return body.destinations[0]?.config;
    };

    it('a MEMBER is shown the host only, never the path', async () => {
      expect(await webhookConfig(member)).toEqual({ url: 'https://hooks.zapier.com' });
    });

    it('THE CONTROL — the OWNER is shown the address in full', async () => {
      expect(await webhookConfig(owner)).toEqual({ url: URL_IN_FULL });
    });
  });
});

/**
 * THE TWO SLACK READS. Both are `owner`, and both are the FIRST STEPS OF
 * CONNECTING AN OUTBOUND CHANNEL rather than reads about the site — so they sit
 * on the write side of the line, unlike `GET /connect/destinations`. The app
 * reads a 403 off a gate to decide whether to draw a button, and a member
 * allowed to list channels is a member shown a picker that cannot save.
 */
describe('the Slack reads are owner-gated, because they are half of a write', () => {
  for (const path of ['/connect/destinations/slack/start', '/connect/destinations/slack/channels']) {
    describe(`GET ${path}`, () => {
      it('refuses a NON-MEMBER with 403', async () => {
        expect((await get(`${path}?ws=${ws}`, as(stranger))).status).toBe(403);
      });

      it('refuses a MEMBER with 403', async () => {
        expect((await get(`${path}?ws=${ws}`, as(member))).status).toBe(403);
      });

      it('refuses an unauthenticated caller with 401', async () => {
        expect((await get(`${path}?ws=${ws}`, anonymous)).status).toBe(401);
      });

      it('lets the OWNER through, and answers HONESTLY that Slack is not connectable', async () => {
        // 200 with `configured: false` rather than an error status: a missing
        // credential is a true and complete answer to "can I connect Slack?",
        // and a 5xx would make the room render "something went wrong" over a
        // thing that is simply not built yet.
        const res = await get(`${path}?ws=${ws}`, as(owner));
        expect(res.status).toBe(200);
        const body = (await res.json()) as { configured: boolean; reason?: string };
        expect(body.configured).toBe(false);
        expect(body.reason ?? '').toContain('Slack app');
      });
    });
  }
});

describe('a malformed request is refused at the parser, and that is a different refusal', () => {
  it('answers 400 for a missing workspace, having read no row', async () => {
    // The service-wide gate is gone, so a route must parse `ws` before it can
    // ask who is a member of it — a malformed request therefore reads 400
    // where the old shared-secret gate answered 401. That leaks nothing, and a
    // refusal test that sends a malformed request is testing the parser.
    expect((await post('/connect/destinations', { action: 'add' }, as(owner))).status).toBe(400);
  });

  it('answers 404 for an action nobody has heard of — AFTER the role check', async () => {
    expect(
      (await post('/connect/destinations', { ws, action: 'reticulate' }, as(stranger))).status,
    ).toBe(403);
    expect((await post('/connect/destinations', { ws, action: 'reticulate' }, as(owner))).status).toBe(
      404,
    );
  });
});
