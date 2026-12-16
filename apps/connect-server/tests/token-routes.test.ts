/**
 * THE OWNER DOOR: minting, listing and revoking the credentials the other
 * server accepts. Ported from `.archive/web/tests/200-api-tokens.test.ts` and
 * `212-token-routes.test.ts`.
 *
 * The property that matters most, and the one the archive's 212 was built
 * around: THE PLAINTEXT IS RETURNED EXACTLY ONCE. Everything after that mint
 * response — the list route, the row beside the token, the database — holds a
 * digest and a public id and nothing that can be presented as a credential.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { API_SCOPES, MAX_TOKEN_DAYS } from '../../../packages/db/src/api-tokens';
import { createConnectServer } from '../server.ts';
import { JWT_SECRET, accountCookie } from './authz-fixtures.ts';

/**
 * SINCE PHASE 2 every token route also resolves `(user, workspace) -> role`
 * (mint and revoke require `owner`, the list requires `member`), so every
 * request here carries the workspace owner's `__Host-cvl_account` cookie as well as
 * the shared secret. What each refusal is worth on its own is
 * `token-authz.test.ts`; this file is about what the routes DO for somebody
 * entitled to use them.
 */
const ENV = {
  PREVIEW_BASE_URL: 'http://localhost:3000',
  SUPABASE_JWT_SECRET: JWT_SECRET,
};
const OWNER = '22222222-2222-4222-8222-222222222222';

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = (db as unknown as { driver: PgDriver }).driver;
  ws = (await db.createWorkspace('token routes', 'https://site.example')).workspace_id;
  await driver.exec(`insert into auth.users (id, email) values ($1, $2) on conflict (id) do nothing`, [
    OWNER,
    'owner@example.com',
  ]);
  await driver.exec(
    `insert into workspace_members (workspace_id, user_id, role, created_at)
     values ($1, $2, 'owner', now()) on conflict do nothing`,
    [ws, OWNER],
  );
  server = createConnectServer({ env: ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

/** `res.json()` is `unknown` under strict TS, which is correct — a response body
 *  is not typed by the fetch API. Named here so each assertion says what it
 *  expects rather than every call site widening the check. */
type Json = Record<string, any>;
const asJson = async (res: Response): Promise<Json> => (await res.json()) as Json;

const authed = {
  'content-type': 'application/json',
  cookie: accountCookie(OWNER, 'owner@example.com'),
};

const post = (path: string, body: unknown, headers: Record<string, string> = authed) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

const get = (path: string, headers: Record<string, string> = authed) =>
  fetch(`${base}${path}`, { headers });

describe('the owner gate is in front of every token route', () => {
  it('refuses a mint with no __Host-cvl_account cookie', async () => {
    const res = await post('/api/tokens', { ws, name: 'x', scopes: ['board:read'] }, {
      'content-type': 'application/json',
    });
    expect(res.status).toBe(401);
  });

  it('refuses a list with no __Host-cvl_account cookie', async () => {
    expect((await get(`/api/tokens?ws=${ws}`, {})).status).toBe(401);
  });

  it('refuses a revoke with no __Host-cvl_account cookie', async () => {
    const res = await post('/api/tokens/revoke', { ws, id: 'x' }, { 'content-type': 'application/json' });
    expect(res.status).toBe(401);
  });
});

describe('minting', () => {
  it('returns the plaintext exactly once, and never again', async () => {
    const res = await post('/api/tokens', { ws, name: 'agent', scopes: ['board:read'] });
    expect(res.status).toBe(201);
    const body = await asJson(res);
    expect(body.token).toMatch(/^cvl_pat_[0-9a-f]{12}_[0-9a-f]{64}$/);

    // The row beside it carries no way to derive the secret.
    expect(body.row.secret_hash).toBeUndefined();
    expect(JSON.stringify(body.row)).not.toContain(body.token);

    // And the list route, which is the only other place a token is described,
    // cannot hand it back.
    const listed = await asJson(await get(`/api/tokens?ws=${ws}`));
    expect(JSON.stringify(listed)).not.toContain(body.token);
    for (const row of listed.tokens) expect(row.secret_hash).toBeUndefined();
  });

  it('stores a digest, not the secret', async () => {
    const body = await asJson(await post('/api/tokens', { ws, name: 'digest', scopes: ['board:read'] }));
    const rows = await driver.query<{ secret_hash: string; token_id: string }>(
      'select secret_hash, token_id from api_tokens where name = $1',
      ['digest'],
    );
    expect(rows[0]!.secret_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(body.token).toContain(rows[0]!.token_id);
    // The clear half is the ID, for an O(1) lookup. The secret half is not in
    // the table in any recoverable form.
    expect(body.token).not.toContain(rows[0]!.secret_hash);
  });

  it('refuses an unnamed token — one nobody dares revoke', async () => {
    const res = await post('/api/tokens', { ws, name: '  ', scopes: ['board:read'] });
    expect(res.status).toBe(400);
    expect((await asJson(res)).error).toBe('bad_name');
  });

  it('refuses a token with no scopes, saying what that would read', async () => {
    const res = await post('/api/tokens', { ws, name: 'empty', scopes: [] });
    expect(res.status).toBe(400);
    const body = await asJson(res);
    expect(body.error).toBe('bad_scopes');
    expect(body.detail).toMatch(/read nothing/i);
  });

  it('refuses an unknown scope and publishes the vocabulary', async () => {
    const res = await post('/api/tokens', { ws, name: 'bogus', scopes: ['everything:read'] });
    expect(res.status).toBe(400);
    expect((await asJson(res)).available).toEqual([...API_SCOPES]);
  });

  it('refuses an expiry outside the bound', async () => {
    for (const days of [0, MAX_TOKEN_DAYS + 1, 1.5]) {
      const res = await post('/api/tokens', { ws, name: 'exp', scopes: ['board:read'], expires_in_days: days });
      expect(res.status).toBe(400);
    }
  });

  it('mints nothing for a workspace with no signed-in member', async () => {
    // A token attributed to nobody mints fine and then fails its very first
    // call with creator_not_member, which is worse than no token. This used to
    // be a 409 `no_owner` from a lookup that guessed at an owner; since Phase 2
    // the protection is STRUCTURAL and the refusal comes one step earlier.
    // `created_by` is now the account that actually made the request, so a
    // workspace nobody is an owner of has nobody who can reach the mint at all.
    const orphan = (await db.createWorkspace('orphan', 'https://o.example')).workspace_id;
    const res = await post('/api/tokens', { ws: orphan, name: 'x', scopes: ['board:read'] });
    expect(res.status).toBe(403);
    expect((await asJson(res)).error).toBe('not a member of this workspace');
    const rows = await driver.query<{ n: string }>(
      'select count(*)::text as n from api_tokens where workspace_id = $1',
      [orphan],
    );
    expect(rows[0]?.n, 'a refused mint left a credential behind').toBe('0');
  });

  it('attributes the token to the account that minted it, not to a guess', async () => {
    const res = await post('/api/tokens', { ws, name: 'attributed', scopes: ['board:read'] });
    expect(res.status).toBe(201);
    const rows = await driver.query<{ created_by: string }>(
      'select created_by from api_tokens where workspace_id = $1 and name = $2',
      [ws, 'attributed'],
    );
    expect(rows[0]?.created_by).toBe(OWNER);
  });
});

describe('listing and revoking', () => {
  it('lists what the workspace issued, newest included', async () => {
    await post('/api/tokens', { ws, name: 'listed', scopes: ['board:read'] });
    const body = await asJson(await get(`/api/tokens?ws=${ws}`));
    expect(body.tokens.some((t: { name: string }) => t.name === 'listed')).toBe(true);
  });

  it('revokes by id, and a second revoke is a not_found', async () => {
    const minted = await asJson(await post('/api/tokens', { ws, name: 'doomed', scopes: ['board:read'] }));
    expect((await post('/api/tokens/revoke', { ws, id: minted.row.id })).status).toBe(200);
    expect((await post('/api/tokens/revoke', { ws, id: minted.row.id })).status).toBe(404);
  });

  it('revokes by DELETE /api/tokens/:id?ws= too — the spelling the dashboard uses on production', async () => {
    // Production serves the archived `DELETE /api/tokens/[id]`; this server is
    // what the same dashboard talks to in local dev. One spelling for both.
    const minted = await asJson(await post('/api/tokens', { ws, name: 'doomed-2', scopes: ['board:read'] }));
    const del = (path: string, headers: Record<string, string> = authed) =>
      fetch(`${base}${path}`, { method: 'DELETE', headers });
    expect((await del(`/api/tokens/${minted.row.id}?ws=${ws}`)).status).toBe(200);
    expect((await del(`/api/tokens/${minted.row.id}?ws=${ws}`)).status).toBe(404);
    expect((await del(`/api/tokens/${minted.row.id}`)).status).toBe(400);
    expect((await del(`/api/tokens/${minted.row.id}?ws=${ws}`, { 'content-type': 'application/json' })).status).toBe(401);
  });

  it('QA-132: a revoked token stays on the list, marked revoked, so "Expired or revoked" can show it on a revisit', async () => {
    const minted = await asJson(await post('/api/tokens', { ws, name: 'revoked-but-listed', scopes: ['board:read'] }));
    expect((await post('/api/tokens/revoke', { ws, id: minted.row.id })).status).toBe(200);
    const body = await asJson(await get(`/api/tokens?ws=${ws}`));
    const row = body.tokens.find((t: { id: string }) => t.id === minted.row.id);
    expect(row?.name).toBe('revoked-but-listed');
    expect(typeof row?.revoked_at).toBe('string');
  });

  it('QA-132: a token revoked more than 90 days ago drops off the list (a recent list, not every sign-in)', async () => {
    const minted = await asJson(await post('/api/tokens', { ws, name: 'long-gone', scopes: ['board:read'] }));
    await driver.exec(`update api_tokens set revoked_at = now() - interval '100 days' where id = $1`, [minted.row.id]);
    const body = await asJson(await get(`/api/tokens?ws=${ws}`));
    expect(body.tokens.some((t: { id: string }) => t.id === minted.row.id)).toBe(false);
  });

  it('cannot revoke another workspace token', async () => {
    const minted = await asJson(await post('/api/tokens', { ws, name: 'mine', scopes: ['board:read'] }));
    const other = (await db.createWorkspace('other', 'https://x.example')).workspace_id;
    // THE CALLER OWNS BOTH WORKSPACES, deliberately. Since Phase 2 a caller who
    // names a workspace they hold no role in is refused 403 by `requireRole`
    // and never reaches the statement — which would make this case about the
    // gate rather than about the UPDATE. Owning both puts the statement's own
    // workspace scoping back under test, which is the property this asserts:
    // an id from another tenant is a not_found, never a revoke.
    await driver.exec(
      `insert into workspace_members (workspace_id, user_id, role, created_at)
       values ($1, $2, 'owner', now()) on conflict do nothing`,
      [other, OWNER],
    );
    const res = await post('/api/tokens/revoke', { ws: other, id: minted.row.id });
    expect(res.status).toBe(404);
    // And it is genuinely still live, not merely reported as absent.
    const rows = await driver.query<{ revoked_at: string | null }>(
      'select revoked_at from api_tokens where id = $1',
      [minted.row.id],
    );
    expect(rows[0]!.revoked_at).toBeNull();
  });
});
