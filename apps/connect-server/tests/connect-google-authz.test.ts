import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import { bindConnection, setConnectionAsset, type PgDriver } from '../lib/connections-store.ts';
import { resetConnectDebounceForTesting } from '../lib/connect-channels.ts';
import { resetPipedreamTokenCacheForTesting } from '../lib/pipedream.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PHASE 2 — the BROKERED GOOGLE family (Search Console, Business Profile).
 *
 * `docs/design/AUTHZ-INVENTORY.md` §1: `POST /connect/:provider/revoke` —
 * "disconnects a channel" — `🚨 NO CHECK`. `link` and `asset` were the same.
 *
 * WHAT MAKES THIS FAMILY DIFFERENT FROM THE REST. Nothing here holds an OAuth
 * token — Pipedream injects the tenant's credentials server-side and this
 * process only ever names an account id. That is a custody property, and it is
 * NOT an authorization one: an unchecked `link` mints a consent URL that binds
 * a Google account into somebody else's workspace, an unchecked `asset` repoints
 * which property their reports are read from, and an unchecked `revoke` cuts
 * their connector off and parks a delete against their Pipedream account. Every
 * one of those is done through our custody, on their tenancy, by somebody with
 * no role in it.
 *
 * THE PROVIDER IS IN THE PATH AND THE WORKSPACE IS IN THE BODY, which is worth
 * naming: `/connect/:provider/:action` is matched by a regex, so the check has
 * to be applied per matched action rather than by one prefix rule. Both
 * providers are exercised below for exactly that reason.
 *
 * NO `Origin` HEADER IS SENT ANYWHERE IN THIS FILE — see `authz-fixtures.ts`.
 */

const ENV = {
  ...AUTHZ_ENV,
  PIPEDREAM_CLIENT_ID: 'pd-authz-test',
  PIPEDREAM_CLIENT_SECRET: 'pd-secret-test',
  PIPEDREAM_PROJECT_ID: 'proj-authz',
};

const GSC = 'google_search_console';
const GBP = 'google_business_profile';
const SITES = [{ siteUrl: 'https://site.example/', permissionLevel: 'siteOwner' }];

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;

let owner: Principal;
let member: Principal;
let stranger: Principal;

/** Every outbound call — the broker and, through its proxy, Google. */
let vendorCalls: string[] = [];

const answer = (status: number, body: unknown) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body ?? {}),
  }) as unknown as Response;

/** Pipedream, and the Google APIs behind its proxy. */
const fetchImpl = (async (input: unknown, init?: RequestInit) => {
  const u = String(input);
  vendorCalls.push(`${init?.method ?? 'GET'} ${u}`);
  if (u.includes('/oauth/token')) return answer(200, { access_token: 'plat-tok', expires_in: 3600 });
  if (u.endsWith(`/connect/${ENV.PIPEDREAM_PROJECT_ID}/tokens`)) {
    return answer(200, {
      token: 'ct',
      connect_link_url: 'https://pipedream.com/_static/connect.html?token=ct',
      expires_at: '2026-08-22T17:00:00Z',
    });
  }
  if (u.includes('/accounts?external_user_id=')) {
    return answer(200, {
      data: [
        { id: 'apn_gsc', healthy: true, created_at: '2026-08-01T00:00:00Z', app: { name_slug: GSC } },
        { id: 'apn_gbp', healthy: true, created_at: '2026-08-01T00:00:00Z', app: { name_slug: 'google_my_business' } },
      ],
    });
  }
  if (/\/accounts\/[^?]+$/.test(u) && init?.method === 'DELETE') return answer(200, {});
  if (u.includes('/proxy/')) {
    const upstream = Buffer.from(/\/proxy\/([^?]+)/.exec(u)![1]!, 'base64url').toString('utf8');
    if (upstream.endsWith('/webmasters/v3/sites')) return answer(200, { siteEntry: SITES });
    if (upstream.includes('searchAnalytics/query')) return answer(200, { rows: [] });
    if (upstream.includes('mybusinessaccountmanagement')) return answer(200, { accounts: [{ name: 'accounts/1' }] });
    if (upstream.includes('mybusinessbusinessinformation')) {
      return answer(200, { locations: [{ name: 'locations/456', title: 'Main Shop' }] });
    }
    if (upstream.includes('businessprofileperformance')) {
      return answer(200, { multiDailyMetricTimeSeries: [{ dailyMetricTimeSeries: [] }] });
    }
  }
  throw new Error(`unexpected fetch: ${u}`);
}) as unknown as typeof fetch;

const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });

/** Every brokered connection row this workspace has, whole. */
const channelState = () =>
  driver.query<{
    provider: string;
    status: string;
    asset_ref: string | null;
    pipedream_account_id: string | null;
    revoke_requested_at: string | null;
    pending_delete_account_id: string | null;
  }>(
    `select provider, status, asset_ref, pipedream_account_id, revoke_requested_at,
            pending_delete_account_id
       from connections where workspace_id = $1 order by provider`,
    [ws],
  );

/** Connected, and pointed at a property — what asset and data need. */
const connect = async () => {
  await bindConnection(driver, ws, GSC, 'production', 'apn_gsc');
  await setConnectionAsset(driver, ws, GSC, 'production', 'https://site.example/', 'site.example', 'apn_gsc');
  await bindConnection(driver, ws, GBP, 'production', 'apn_gbp');
  await setConnectionAsset(driver, ws, GBP, 'production', 'locations/456', 'Main Shop', 'apn_gbp');
};

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('theirs', 'https://site.example')).workspace_id;

  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  stranger = await seedPrincipal(db, 'stranger@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');

  server = createConnectServer({ env: ENV, store: driver, fetchImpl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  resetConnectDebounceForTesting();
  resetPipedreamTokenCacheForTesting();
  await driver.exec('delete from connections where workspace_id = $1', [ws]);
  vendorCalls = [];
});

interface MutatingRoute {
  name: string;
  setup: () => Promise<void>;
  send: (headers: Record<string, string>) => Promise<Response>;
  /** The state a refusal must leave exactly as `setup` left it. */
  witness: () => Promise<unknown>;
}

const MUTATING: MutatingRoute[] = [
  {
    name: `POST /connect/${GSC}/link`,
    setup: async () => {},
    send: (headers) => post(`/connect/${GSC}/link`, { ws }, headers),
    witness: channelState,
  },
  {
    name: `POST /connect/${GBP}/link`,
    setup: async () => {},
    send: (headers) => post(`/connect/${GBP}/link`, { ws }, headers),
    witness: channelState,
  },
  {
    name: `POST /connect/${GSC}/asset`,
    setup: connect,
    send: (headers) => post(`/connect/${GSC}/asset`, { ws, asset_ref: 'https://site.example/' }, headers),
    witness: channelState,
  },
  {
    // Cuts the workspace's connector off AND parks a delete against their
    // Pipedream account.
    name: `POST /connect/${GSC}/revoke`,
    setup: connect,
    send: (headers) => post(`/connect/${GSC}/revoke`, { ws }, headers),
    witness: channelState,
  },
  {
    name: `POST /connect/${GBP}/revoke`,
    setup: connect,
    send: (headers) => post(`/connect/${GBP}/revoke`, { ws }, headers),
    witness: channelState,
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
 * THE CONNECTOR, SAID ON ITS OWN. "Writes nothing" is a deep-equal on the rows;
 * this is what a person would notice — after a refused revoke the workspace's
 * Search Console is still connected, and no delete was parked against their
 * Pipedream account.
 */
describe(`POST /connect/${GSC}/revoke — a refusal disconnects nothing`, () => {
  beforeEach(connect);

  const stillConnected = async () => {
    const [row] = await driver.query<{ status: string; revoke_requested_at: string | null }>(
      'select status, revoke_requested_at from connections where workspace_id = $1 and provider = $2',
      [ws, GSC],
    );
    return row?.status === 'connected' && row?.revoke_requested_at === null;
  };

  it('a NON-MEMBER cannot cut it', async () => {
    expect((await post(`/connect/${GSC}/revoke`, { ws }, as(stranger))).status).toBe(403);
    expect(await stillConnected(), 'a non-member disconnected somebody else’s Search Console').toBe(true);
  });

  it('a MEMBER cannot cut it', async () => {
    expect((await post(`/connect/${GSC}/revoke`, { ws }, as(member))).status).toBe(403);
    expect(await stillConnected(), 'a read-only member disconnected Search Console').toBe(true);
  });

  it('the shared secret with no cookie cannot cut it', async () => {
    expect((await post(`/connect/${GSC}/revoke`, { ws }, as())).status).toBe(401);
    expect(await stillConnected()).toBe(true);
  });

  it('THE CONTROL — the owner can, so the three above are the gate', async () => {
    expect((await post(`/connect/${GSC}/revoke`, { ws }, as(owner))).status).toBe(200);
    expect(await stillConnected()).toBe(false);
  });
});

/**
 * A refused `link` must hand back no consent URL. A 403 that still returned a
 * live `connect_link_url` would let a stranger bind their own Google account
 * into this workspace, and the row-level witness above would not see it because
 * the row appears later, when reconciliation notices the account.
 */
describe(`POST /connect/${GSC}/link — a refusal hands out no consent URL`, () => {
  const cases: Array<[string, () => Record<string, string>, number]> = [
    ['a NON-MEMBER', () => as(stranger), 403],
    ['a MEMBER', () => as(member), 403],
    ['the shared secret alone', () => as(), 401],
  ];

  for (const [who, headers, status] of cases) {
    it(`${who} gets no link, and the broker is never called`, async () => {
      vendorCalls = [];
      const res = await post(`/connect/${GSC}/link`, { ws }, headers());
      expect(res.status).toBe(status);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.url, 'a refused link handed out a working consent URL').toBeUndefined();
      expect(vendorCalls, 'a refused caller reached Pipedream').toEqual([]);
    });
  }

  it('THE CONTROL — the owner does get one, so the three above mean something', async () => {
    vendorCalls = [];
    const res = await post(`/connect/${GSC}/link`, { ws }, as(owner));
    expect(res.status).toBe(200);
    expect(String(((await res.json()) as { url: string }).url)).toContain(`app=${GSC}`);
    expect(vendorCalls.length, 'the fixture never reaches the broker, so this suite proves nothing').toBeGreaterThan(0);
  });
});

/** Reads are a MEMBER right, as in the board family. */
describe('GET /connect/channels — a read', () => {
  beforeEach(connect);

  it('refuses a NON-MEMBER with 403', async () => {
    expect((await get(`/connect/channels?ws=${ws}`, as(stranger))).status).toBe(403);
  });

  it('lets a MEMBER read', async () => {
    expect((await get(`/connect/channels?ws=${ws}`, as(member))).status).toBe(200);
  });

  it('lets the OWNER read', async () => {
    expect((await get(`/connect/channels?ws=${ws}`, as(owner))).status).toBe(200);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await get(`/connect/channels?ws=${ws}`, as())).status).toBe(401);
  });

  it('never reconciles for a refused caller — the broker is not called at all', async () => {
    vendorCalls = [];
    expect((await get(`/connect/channels?ws=${ws}`, as(stranger))).status).toBe(403);
    expect(vendorCalls).toEqual([]);
  });
});

describe(`GET /connect/${GSC}/asset — a read`, () => {
  beforeEach(connect);

  it('refuses a NON-MEMBER with 403', async () => {
    expect((await get(`/connect/${GSC}/asset?ws=${ws}`, as(stranger))).status).toBe(403);
  });

  it('lets a MEMBER read', async () => {
    expect((await get(`/connect/${GSC}/asset?ws=${ws}`, as(member))).status).toBe(200);
  });

  it('lets the OWNER read', async () => {
    expect((await get(`/connect/${GSC}/asset?ws=${ws}`, as(owner))).status).toBe(200);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await get(`/connect/${GSC}/asset?ws=${ws}`, as())).status).toBe(401);
  });
});

describe('GET /connect/:provider/data — the reads that carry the customer’s Google data', () => {
  beforeEach(connect);

  const gscData = (headers: Record<string, string>) =>
    get(`/connect/${GSC}/data?ws=${ws}&from=2026-08-01&to=2026-08-20`, headers);
  const gbpData = (headers: Record<string, string>) =>
    get(`/connect/${GBP}/data?ws=${ws}&from=2026-08-01&to=2026-08-20`, headers);

  it('refuses a NON-MEMBER with 403 on both, and never calls Google', async () => {
    vendorCalls = [];
    expect((await gscData(as(stranger))).status).toBe(403);
    expect((await gbpData(as(stranger))).status).toBe(403);
    expect(vendorCalls, 'a non-member read somebody else’s Google data').toEqual([]);
  });

  it('lets a MEMBER read both', async () => {
    expect((await gscData(as(member))).status).toBe(200);
    expect((await gbpData(as(member))).status).toBe(200);
  });

  it('lets the OWNER read both', async () => {
    expect((await gscData(as(owner))).status).toBe(200);
    expect((await gbpData(as(owner))).status).toBe(200);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await gscData(as())).status).toBe(401);
    expect((await gbpData(as())).status).toBe(401);
  });
});
