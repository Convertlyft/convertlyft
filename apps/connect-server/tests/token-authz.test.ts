import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PHASE 2 — the TOKEN family: mint, list, revoke.
 *
 * `docs/design/AUTHZ-INVENTORY.md` §1 lists `POST /api/tokens` as `🚨 NO CHECK`
 * and says what it does: **mints a PAT**. A credential, workspace-bound, that
 * `apps/mcp-server` then accepts on every call — so an unchecked mint is not a
 * write another write can undo, it is a key that leaves the building. That is
 * why this family is done second, straight after the money.
 *
 * THE ROLES MATCH THE ARCHIVED SURFACE, DELIBERATELY. `.archive/web/` is what
 * production serves today, and it has already decided this:
 *   `.archive/web/app/api/tokens/route.ts:40`      GET    -> 'member'
 *   `.archive/web/app/api/tokens/route.ts:55`      POST   -> 'owner'
 *   `.archive/web/app/api/tokens/[id]/route.ts:40` DELETE -> 'owner'
 * `POST /api/tokens/revoke` here is that DELETE by another spelling, so it is
 * `owner` too. Two layers guarding the same table must not disagree about who
 * may mint — if one ever has to change, both change.
 *
 * THE INVENTORY IS STALE ON THIS POINT and it is worth naming: §4 records
 * `POST /api/tokens` as a carve-out ("member mints read-scoped PATs") and
 * `DELETE /api/tokens/:id` as "a deliberate member carve-out". Read against the
 * three files above, both are `owner` today. The parallel Phase 2 lane moved
 * them and the inventory was not updated.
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

/** Every credential this workspace holds, and whether it still works. */
const tokenRows = () =>
  driver.query<{ id: string; name: string; revoked_at: string | null }>(
    'select id, name, revoked_at from api_tokens where workspace_id = $1 order by created_at, name',
    [ws],
  );

/** A token minted by the owner, so a refusal has something to fail to revoke. */
const mintOne = async (name: string): Promise<string> => {
  const res = await post('/api/tokens', { ws, name, scopes: ['board:read'] }, as(owner));
  expect(res.status, 'the fixture mint failed, so nothing below tests what it says').toBe(201);
  return ((await res.json()) as { row: { id: string } }).row.id;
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
  await driver.exec('delete from api_tokens');
});

interface MutatingRoute {
  name: string;
  setup: () => Promise<void>;
  send: (headers: Record<string, string>) => Promise<Response>;
  /** The state a refusal must leave exactly as `setup` left it. */
  witness: () => Promise<unknown>;
  /** What the OWNER's success answers. 201 for a mint: it creates a thing. */
  ok?: number;
}

/** Assigned in `setup`, read in `send`. */
let victim = '';

const MUTATING: MutatingRoute[] = [
  {
    name: 'POST /api/tokens (mint a PAT)',
    setup: async () => {},
    send: (headers) => post('/api/tokens', { ws, name: 'a key', scopes: ['board:read'] }, headers),
    witness: tokenRows,
    ok: 201,
  },
  {
    name: 'POST /api/tokens/revoke',
    setup: async () => {
      victim = await mintOne('a key to kill');
    },
    send: (headers) => post('/api/tokens/revoke', { ws, id: victim }, headers),
    witness: tokenRows,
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
      expect((await route.send(as(owner))).status).toBe(route.ok ?? 200);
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
 * A CREDENTIAL, SAID ON ITS OWN. The table above proves the row count does not
 * move. This proves the thing that actually matters about a refused mint: no
 * plaintext came back in the body. A 403 that still handed out a working key
 * would satisfy every assertion above it.
 */
describe('POST /api/tokens — a refusal hands out no credential', () => {
  const mint = (headers: Record<string, string>) =>
    post('/api/tokens', { ws, name: 'a key', scopes: ['board:read'] }, headers);

  const cases: Array<[string, () => Record<string, string>, number]> = [
    ['a NON-MEMBER', () => as(stranger), 403],
    ['a MEMBER', () => as(member), 403],
    ['the shared secret alone', () => as(), 401],
  ];

  for (const [who, headers, status] of cases) {
    it(`${who} gets no plaintext token back`, async () => {
      const res = await mint(headers());
      expect(res.status).toBe(status);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.token, 'a refused mint returned a usable credential').toBeUndefined();
      expect(JSON.stringify(body)).not.toMatch(/cvl_pat_/);
    });
  }

  it('THE CONTROL — the owner does get one, so the three above mean something', async () => {
    const res = await mint(as(owner));
    expect(res.status).toBe(201);
    expect((await res.json()) as { token: string }).toMatchObject({
      token: expect.stringMatching(/^cvl_pat_/),
    });
  });
});

/**
 * A CROSS-TENANT REVOKE. `revokeApiToken` already scopes its UPDATE to the
 * workspace, so an id from another tenant answered 404 rather than revoking
 * somebody else's key. That was true before this change and stays true — but it
 * was the STATEMENT doing the work, not a check. Now the caller is refused for
 * naming a workspace they hold no role in, which is the refusal that survives
 * somebody rewriting the statement.
 */
describe('POST /api/tokens/revoke — the workspace in the body is not the caller to choose', () => {
  it('refuses an owner of ANOTHER workspace, and the token stays live', async () => {
    const other = (await db.createWorkspace('somebody else', 'https://b.example')).workspace_id;
    const ownerB = await seedPrincipal(db, 'owner-b@example.com');
    await grant(db, other, ownerB, 'owner');

    const id = await mintOne('not yours');
    expect((await post('/api/tokens/revoke', { ws, id }, as(ownerB))).status).toBe(403);
    expect((await tokenRows())[0]?.revoked_at, 'a stranger revoked a live credential').toBeNull();
  });
});

/** Reads are a MEMBER right, exactly as the archived route already has it. */
describe('GET /api/tokens — the list is a member right, not an owner one', () => {
  it('refuses a NON-MEMBER with 403', async () => {
    expect((await get(`/api/tokens?ws=${ws}`, as(stranger))).status).toBe(403);
  });

  it('lets a MEMBER read', async () => {
    expect((await get(`/api/tokens?ws=${ws}`, as(member))).status).toBe(200);
  });

  it('lets the OWNER read', async () => {
    expect((await get(`/api/tokens?ws=${ws}`, as(owner))).status).toBe(200);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await get(`/api/tokens?ws=${ws}`, as())).status).toBe(401);
  });

  it('never returns a digest to anybody, member or owner', async () => {
    await mintOne('listed');
    const body = await (await get(`/api/tokens?ws=${ws}`, as(member))).text();
    expect(body).not.toMatch(/secret_hash/);
  });
});

/**
 * CVL-990 F1, as `.archive/web/app/api/tokens/route.ts`: a credential never mints one. This route authenticates by the
 * account cookie alone, so a request that presents an Authorization header (any scheme) mints nothing, whatever cookie
 * rides with it.
 */
describe('POST /api/tokens — a token never mints a token (CVL-990 F1)', () => {
  const REFUSED = { error: 'a token cannot create a token: sign in and send this without an Authorization header', code: 'token_cannot_mint' };
  const reader = async () => {
    const res = await post('/api/tokens', { ws, name: 'reader', scopes: ['board:read'] }, as(owner));
    expect(res.status, 'the fixture mint failed').toBe(201);
    return ((await res.json()) as { token: string }).token;
  };

  it('a fresh owner cookie beside an Authorization header is refused, and nothing is minted', async () => {
    const token = await reader();
    const before = await tokenRows();
    for (const authorization of [`Bearer ${token}`, `Token ${token}`, 'Basic dXNlcjpwYXNz']) {
      const res = await post('/api/tokens', { ws, name: 'stronger', scopes: ['board:read'] }, { ...as(owner), authorization });
      expect(res.status, authorization.split(' ')[0]).toBe(403);
      expect(await res.json()).toEqual(REFUSED);
    }
    expect(await tokenRows()).toEqual(before);
  });

  it('a valid token with no cookie cannot mint', async () => {
    const token = await reader();
    const before = await tokenRows();
    const res = await post('/api/tokens', { ws, name: 'stronger', scopes: ['board:read'] }, { ...as(), authorization: `Bearer ${token}` });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(REFUSED);
    expect(await tokenRows()).toEqual(before);
  });
});
