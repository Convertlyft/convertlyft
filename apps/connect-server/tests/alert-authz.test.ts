import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PHASE 2 — the ALERT family.
 *
 * `docs/design/AUTHZ-INVENTORY.md` §1: `POST /connect/alerts` — "alert rules" —
 * `🚨 NO CHECK`. The interesting damage here is not the row, it is the SILENCE:
 * `disable` and `snooze` stop a workspace being told its site broke, and they
 * leave a page that still looks normal. An unchecked `dismiss` is the same
 * again — it writes a refusal row precisely so the suggester never offers that
 * alert again, which makes it the most durable of the five.
 *
 * So all five actions are named individually below rather than folded into one
 * "POST /connect/alerts" entry. They are one route and five different things to
 * be able to do to somebody else's monitoring.
 *
 * NOTHING HERE TOUCHES `alert_notifications`, and neither does the route — that
 * table's primary key is the no-double-send contract and only the delivery step
 * may write it. Worth restating in a file about who may write what.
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

/**
 * Every rule this workspace has and everything about it that decides whether
 * the owner hears from us: enabled, dismissed, snoozed, and the thresholds.
 */
const alertState = () =>
  driver.query<{
    id: string;
    condition_key: string;
    subject: string;
    enabled: boolean;
    origin: string;
    dismissed_at: string | null;
    snoozed_until: string | null;
    for_days: number;
    throttle_days: number;
  }>(
    `select id, condition_key, subject, enabled, origin, dismissed_at, snoozed_until,
            for_days, throttle_days
       from alert_rules where workspace_id = $1 order by condition_key, subject`,
    [ws],
  );

/** A rule the owner added, for the four actions that need one to exist. */
const makeRule = async (subject = '/pricing'): Promise<string> => {
  const res = await post(
    '/connect/alerts',
    { ws, action: 'add', condition_key: 'traffic_outside', subject, params: { lower: 10 } },
    as(owner),
  );
  expect(res.status, 'the fixture add failed, so nothing below tests what it says').toBe(200);
  return ((await res.json()) as { alert_id: string }).alert_id;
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

  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  await driver.exec('delete from alert_rules where workspace_id = $1', [ws]);
});

interface MutatingRoute {
  name: string;
  setup: () => Promise<void>;
  send: (headers: Record<string, string>) => Promise<Response>;
  /** The state a refusal must leave exactly as `setup` left it. */
  witness: () => Promise<unknown>;
}

/** Assigned in `setup`, read in `send`. */
let rule = '';

/** Far enough ahead to be a real snooze, inside the 90-day cap. */
const soon = () => new Date(Date.now() + 3 * 86_400_000).toISOString();

const MUTATING: MutatingRoute[] = [
  {
    name: 'POST /connect/alerts (add)',
    setup: async () => {},
    send: (headers) =>
      post(
        '/connect/alerts',
        { ws, action: 'add', condition_key: 'traffic_outside', subject: '/new', params: { lower: 5 } },
        headers,
      ),
    witness: alertState,
  },
  {
    // THE SILENCE. A disabled rule stops the workspace hearing that its site
    // broke, and the page it leaves behind looks perfectly normal.
    name: 'POST /connect/alerts (disable)',
    setup: async () => {
      rule = await makeRule();
    },
    send: (headers) => post('/connect/alerts', { ws, action: 'disable', alert_id: rule }, headers),
    witness: alertState,
  },
  {
    name: 'POST /connect/alerts (enable)',
    setup: async () => {
      rule = await makeRule();
      await post('/connect/alerts', { ws, action: 'disable', alert_id: rule }, as(owner));
    },
    send: (headers) => post('/connect/alerts', { ws, action: 'enable', alert_id: rule }, headers),
    witness: alertState,
  },
  {
    // The most durable of the five: a dismissal is a ROW, written so the
    // suggester never offers this alert again.
    name: 'POST /connect/alerts (dismiss)',
    setup: async () => {
      rule = await makeRule();
    },
    send: (headers) => post('/connect/alerts', { ws, action: 'dismiss', alert_id: rule }, headers),
    witness: alertState,
  },
  {
    name: 'POST /connect/alerts (snooze)',
    setup: async () => {
      rule = await makeRule();
    },
    send: (headers) => post('/connect/alerts', { ws, action: 'snooze', alert_id: rule, until: soon() }, headers),
    witness: alertState,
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
 * THE SILENCE, SAID ON ITS OWN. "Writes nothing" is a deep-equal on a witness;
 * this is the sentence a person would actually care about — after a refused
 * request the rule is still watching.
 */
describe('POST /connect/alerts — a refusal never silences a rule', () => {
  let id = '';
  beforeEach(async () => {
    id = await makeRule();
  });

  const stillWatching = async () => {
    const [row] = await driver.query<{ enabled: boolean; snoozed_until: string | null }>(
      'select enabled, snoozed_until from alert_rules where id = $1',
      [id],
    );
    return row?.enabled === true && row?.snoozed_until === null;
  };

  it('a NON-MEMBER cannot switch it off', async () => {
    expect((await post('/connect/alerts', { ws, action: 'disable', alert_id: id }, as(stranger))).status).toBe(403);
    expect(await stillWatching(), 'a non-member silenced an alert').toBe(true);
  });

  it('a MEMBER cannot switch it off', async () => {
    expect((await post('/connect/alerts', { ws, action: 'disable', alert_id: id }, as(member))).status).toBe(403);
    expect(await stillWatching(), 'a read-only member silenced an alert').toBe(true);
  });

  it('a NON-MEMBER cannot quiet it either', async () => {
    expect(
      (await post('/connect/alerts', { ws, action: 'snooze', alert_id: id, until: soon() }, as(stranger))).status,
    ).toBe(403);
    expect(await stillWatching(), 'a non-member snoozed an alert').toBe(true);
  });

  it('THE CONTROL — the owner can, so the three above are the gate', async () => {
    expect((await post('/connect/alerts', { ws, action: 'disable', alert_id: id }, as(owner))).status).toBe(200);
    expect(await stillWatching()).toBe(false);
  });
});

/** Reads are a MEMBER right, as in the board family. */
describe('GET /connect/alerts — a read', () => {
  it('refuses a NON-MEMBER with 403', async () => {
    expect((await get(`/connect/alerts?ws=${ws}`, as(stranger))).status).toBe(403);
  });

  it('lets a MEMBER read', async () => {
    expect((await get(`/connect/alerts?ws=${ws}`, as(member))).status).toBe(200);
  });

  it('lets the OWNER read', async () => {
    expect((await get(`/connect/alerts?ws=${ws}`, as(owner))).status).toBe(200);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await get(`/connect/alerts?ws=${ws}`, as())).status).toBe(401);
  });
});
