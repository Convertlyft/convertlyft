import { vi, afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// The GitHub connector is OFF in the product (owner ruling 2026-10-14; packages/db/src/features.ts).
// This file pins the dormant code behind it, so it runs with the switch on;
// github-connector-off.test.ts pins what the product does with it off.
vi.mock('../../../packages/db/src/features.ts', () => ({ GITHUB_CONNECTOR: true }));
import { createHmac, generateKeyPairSync } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import { createInstallState } from '../lib/github-install.ts';
import {
  bindNativeConnection,
  listConnections,
  setConnectionAsset,
  type PgDriver,
} from '../lib/connections-store.ts';
import { resetInstallationTokenCacheForTesting } from '../lib/connect-native.ts';
import { JWT_SECRET, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

// Endpoint behaviour over a REAL migrated schema (pglite): the role gate, the
// webhook HMAC and both events, asset-pick validation against a
// fresh enumeration, the callback bind, and the fail-closed 503s. Only the
// GitHub HTTP exchange is faked.

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ENV = {
  CONNECT_STATE_SECRET: 'state-secret',
  CONVERTLYFT_GITHUB_APP_ID: '12345',
  CONVERTLYFT_GITHUB_PRIVATE_KEY_BASE64: Buffer.from(
    privateKey.export({ type: 'pkcs8', format: 'pem' }),
  ).toString('base64'),
  CONVERTLYFT_GITHUB_APP_SLUG: 'convertlyft-test',
  CONVERTLYFT_GITHUB_CLIENT_ID: 'cid',
  CONVERTLYFT_GITHUB_CLIENT_SECRET: 'csecret',
  CONVERTLYFT_GITHUB_WEBHOOK_SECRET: 'whsec',
  PREVIEW_BASE_URL: 'http://localhost:3000',
  SUPABASE_JWT_SECRET: JWT_SECRET,
};

const NOW_SEC = Math.floor(Date.now() / 1000);

/** The GitHub API, faked by URL: token mint, repo enumeration, code exchange. */
function fakeGitHub(repos: string[] = ['owner/alpha', 'owner/beta'], heldInstallations: number[] = [555]) {
  return (async (url: string) => {
    const u = String(url);
    if (u.includes('access_tokens') && u.includes('api.github.com')) {
      return {
        ok: true,
        status: 201,
        json: async () => ({ token: 'tok', expires_at: new Date((NOW_SEC + 3600) * 1000).toISOString() }),
        text: async () => '',
      };
    }
    if (u.includes('/installation/repositories')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ repositories: repos.map((full_name) => ({ full_name })) }),
      };
    }
    if (u.includes('/login/oauth/access_token')) {
      return { ok: true, json: async () => ({ access_token: 'u2s' }) };
    }
    if (u.includes('/user/installations')) {
      return { ok: true, json: async () => ({ installations: heldInstallations.map((id) => ({ id })) }) };
    }
    throw new Error(`unexpected fetch: ${u}`);
  }) as unknown as typeof fetch;
}

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
/** Owner of every workspace this file acts on. */
let owner: Principal;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = (db as unknown as { driver: PgDriver }).driver;
  ws = (await db.createWorkspace('connect-server test', 'https://site.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  await grant(db, ws, owner, 'owner');
  authed.cookie = owner.cookie;
  server = createConnectServer({ env: ENV, store: driver, fetchImpl: fakeGitHub() });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => resetInstallationTokenCacheForTesting());

/**
 * SINCE PHASE 2 the six native GitHub routes also resolve
 * `(user, workspace) -> role` (writes need `owner`, the two reads need
 * `member`), so every request here carries the workspace owner's `__Host-cvl_account`
 * cookie — which is now the ONLY credential this service reads. What each
 * refusal is worth on its own is `github-authz.test.ts`; this file is about what
 * the routes DO for somebody entitled to use them, and about the gates that are
 * NOT the role gate — the webhook HMAC and the signed install state.
 *
 * `cookie` is filled in by `beforeAll`, once the account it names exists — a
 * mutation rather than a rebuild, so the `= authed` default parameter below
 * keeps pointing at the same object.
 */
const authed: Record<string, string> = { 'content-type': 'application/json' };
const post = (path: string, body: unknown, headers: Record<string, string> = authed) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

type Json = Record<string, any>;
const asJson = async (res: Response): Promise<Json> => (await res.json()) as Json;

describe('the routes that are NOT role-gated, and the two that are gone', () => {
  it('/health answers with no credential of any kind', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('refuses a caller with no __Host-cvl_account cookie with 401', async () => {
    const res = await post('/connect/github/install', { ws }, { 'content-type': 'application/json' });
    expect(res.status).toBe(401);
  });

  /**
   * THE REVERT GUARD FOR THE WHOLE DELETION.
   *
   * `X-Owner-Token` was this service's entire authorization until Phase 2, and
   * `docs/DESIGN.md` §7.2 says it is "deleted, not merely bypassed". These two
   * cases are what "deleted" means as behaviour rather than as a diff: sending
   * the header changes NOTHING in either direction. A re-introduced gate fails
   * the first (a valid-looking secret with no cookie would be let in); a
   * re-introduced check fails the second (a wrong secret would refuse a request
   * the cookie entitles).
   */
  it('a request carrying X-Owner-Token is still 401 without a cookie — the header buys nothing', async () => {
    const res = await post('/connect/github/install', { ws }, {
      'content-type': 'application/json',
      'X-Owner-Token': 'owner-token',
    });
    expect(res.status).toBe(401);
  });

  it('a WRONG X-Owner-Token does not refuse a request the cookie entitles', async () => {
    const res = await post('/connect/github/install', { ws }, { ...authed, 'X-Owner-Token': 'wrong-on-purpose' });
    expect(res.status).toBe(200);
  });

  /**
   * `GET /connect/local-token` existed only to hand the browser the secret over
   * loopback. It is deleted with it, and this is the revert guard: the route
   * must be gone entirely, not merely refusing — a 200 here would be handing
   * out a credential again.
   */
  it('GET /connect/local-token is gone — 404 on every spelling that used to work', async () => {
    for (const headers of [{}, { Origin: 'http://localhost:3000' }, { Origin: 'http://127.0.0.1:3000' }]) {
      const res = await fetch(`${base}/connect/local-token`, { headers });
      expect(res.status, JSON.stringify(headers)).toBe(404);
      expect(await asJson(res)).not.toHaveProperty('token');
    }
  });
});

describe('install', () => {
  it('mints a signed install URL and never writes a row', async () => {
    const res = await post('/connect/github/install', { ws });
    expect(res.status).toBe(200);
    const body = await asJson(res);
    expect(body.install_url).toMatch(
      /^https:\/\/github\.com\/apps\/convertlyft-test\/installations\/new\?state=/,
    );
    const rows = await listConnections(driver, ws, 'production');
    expect(rows).toEqual([]);
  });

  it('answers 503 github_app_not_configured when the App env is absent', async () => {
    // The GITHUB APP env is what this server is without. `SUPABASE_JWT_SECRET`
    // stays, because the role gate now sits in front of the 503 and a server
    // that could not verify a cookie would answer 401 to everything — which
    // would make this case about identity rather than about configuration.
    const bare = createConnectServer({
      env: { SUPABASE_JWT_SECRET: JWT_SECRET },
      store: driver,
    });
    await new Promise<void>((resolve) => bare.listen(0, '127.0.0.1', resolve));
    const bareBase = `http://127.0.0.1:${(bare.address() as AddressInfo).port}`;
    try {
      for (const path of ['/connect/github/install', '/connect/github/push', '/connect/github/scan']) {
        const res = await fetch(`${bareBase}${path}`, {
          method: 'POST',
          headers: authed,
          body: JSON.stringify({ ws }),
        });
        expect(res.status, path).toBe(503);
        expect((await asJson(res)).error, path).toBe('github_app_not_configured');
      }
    } finally {
      await new Promise((resolve) => bare.close(resolve));
    }
  });
});

describe('callback', () => {
  it('binds the row and redirects to the preview when the installation is held', async () => {
    const state = createInstallState(ws, owner.userId, Date.now(), ENV)!;
    const res = await fetch(
      `${base}/connect/github/callback?installation_id=555&state=${encodeURIComponent(state)}&code=ok`,
      { redirect: 'manual', headers: authed },
    );
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`http://localhost:3000/#/channels?ws=${ws}&github=connected`);
    const rows = await listConnections(driver, ws, 'production');
    expect(rows[0]?.custody).toBe('native');
    expect(rows[0]?.account_ref).toBe('555');
    expect(rows[0]?.status).toBe('connected');
  });

  it('refuses an installation the person does not hold', async () => {
    const state = createInstallState(ws, owner.userId, Date.now(), ENV)!;
    const res = await fetch(
      `${base}/connect/github/callback?installation_id=999&state=${encodeURIComponent(state)}&code=ok`,
      { redirect: 'manual', headers: authed },
    );
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('github=error&reason=not_yours');
  });

  it('refuses a forged state', async () => {
    const res = await fetch(`${base}/connect/github/callback?installation_id=555&state=a.b.c&code=ok`, {
      redirect: 'manual',
    });
    expect(res.headers.get('location')).toContain('github=error&reason=bad_state');
  });

  it('refuses a non-numeric installation id', async () => {
    const res = await fetch(`${base}/connect/github/callback?installation_id=abc&state=x&code=y`, {
      redirect: 'manual',
    });
    expect(res.headers.get('location')).toContain('github=error&reason=bad_installation');
  });
});

describe('asset pick', () => {
  it('enumerates fresh and stores only a repository the installation exposes', async () => {
    await bindNativeConnection(driver, ws, 'github', 'production', '4242');

    const list = await fetch(`${base}/connect/github/asset?ws=${ws}`, { headers: authed });
    expect(list.status).toBe(200);
    const listed = await asJson(list);
    expect(listed.choices).toEqual([
      { id: 'owner/alpha', label: 'owner/alpha' },
      { id: 'owner/beta', label: 'owner/beta' },
    ]);

    // A repository not in the fresh enumeration is refused.
    const bad = await post('/connect/github/asset', { ws, asset_ref: 'owner/evil', asset_label: 'owner/evil' });
    expect(bad.status).toBe(400);
    expect((await asJson(bad)).error).toBe('invalid_asset');

    // A real one stores — and the label is the enumeration's, not the client's.
    const good = await post('/connect/github/asset', { ws, asset_ref: 'owner/beta', asset_label: 'FORGED' });
    expect(good.status).toBe(200);
    expect(await good.json()).toEqual({ asset_ref: 'owner/beta', asset_label: 'owner/beta' });
    const rows = await listConnections(driver, ws, 'production');
    expect(rows[0]?.asset_ref).toBe('owner/beta');
    expect(rows[0]?.asset_label).toBe('owner/beta');
  });

  it('a malformed asset_ref never reaches the enumeration', async () => {
    const res = await post('/connect/github/asset', { ws, asset_ref: 'no-slash-shape-but-long' });
    expect(res.status).toBe(400);
  });
});

describe('webhook', () => {
  const sign = (raw: string) =>
    `sha256=${createHmac('sha256', ENV.CONVERTLYFT_GITHUB_WEBHOOK_SECRET).update(raw, 'utf8').digest('hex')}`;
  const deliver = (raw: string, event: string, signature: string | null = sign(raw)) =>
    fetch(`${base}/connect/github/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(signature ? { 'x-hub-signature-256': signature } : {}),
        'x-github-event': event,
      },
      body: raw,
    });

  it('401 on a bad signature, and the row is untouched', async () => {
    await bindNativeConnection(driver, ws, 'github', 'production', '7777');
    const raw = JSON.stringify({ action: 'deleted', installation: { id: 7777 } });
    const res = await deliver(raw, 'installation', 'sha256=deadbeef');
    expect(res.status).toBe(401);
    const rows = await listConnections(driver, ws, 'production');
    expect(rows[0]?.status).toBe('connected');
  });

  it('401 when the webhook secret is unconfigured — never an open door', async () => {
    const bare = createConnectServer({ env: {}, store: driver });
    await new Promise<void>((resolve) => bare.listen(0, '127.0.0.1', resolve));
    try {
      const addr = bare.address() as AddressInfo;
      const raw = JSON.stringify({ action: 'deleted', installation: { id: 7777 } });
      const res = await fetch(`http://127.0.0.1:${addr.port}/connect/github/webhook`, {
        method: 'POST',
        headers: { 'x-hub-signature-256': sign(raw), 'x-github-event': 'installation' },
        body: raw,
      });
      expect(res.status).toBe(401);
    } finally {
      await new Promise((resolve) => bare.close(resolve));
    }
  });

  it('installation.deleted disconnects the row', async () => {
    await bindNativeConnection(driver, ws, 'github', 'production', '8888');
    const raw = JSON.stringify({ action: 'deleted', installation: { id: 8888 } });
    const res = await deliver(raw, 'installation');
    expect(res.status).toBe(200);
    expect((await asJson(res)).handled).toBe('disconnected');
    const rows = await listConnections(driver, ws, 'production');
    expect(rows[0]?.status).toBe('disconnected');
  });

  it('a repository event with action deleted does NOT disconnect (event gate)', async () => {
    await bindNativeConnection(driver, ws, 'github', 'production', '8889');
    const raw = JSON.stringify({ action: 'deleted', installation: { id: 8889 } });
    const res = await deliver(raw, 'repository');
    expect((await asJson(res)).handled).toBe('ignored');
    const rows = await listConnections(driver, ws, 'production');
    expect(rows[0]?.status).toBe('connected');
  });

  it('installation_repositories.removed clears the pick only when it was the picked repo', async () => {
    await bindNativeConnection(driver, ws, 'github', 'production', '9999');
    await setConnectionAsset(driver, ws, 'github', 'production', 'owner/beta', 'owner/beta');

    // Some other repo leaving the installation is none of our business.
    const other = JSON.stringify({
      action: 'removed',
      installation: { id: 9999 },
      repositories_removed: [{ full_name: 'owner/alpha' }],
    });
    await deliver(other, 'installation_repositories');
    let rows = await listConnections(driver, ws, 'production');
    expect(rows[0]?.asset_ref).toBe('owner/beta');

    const picked = JSON.stringify({
      action: 'removed',
      installation: { id: 9999 },
      repositories_removed: [{ full_name: 'owner/beta' }],
    });
    const res = await deliver(picked, 'installation_repositories');
    expect((await asJson(res)).handled).toBe('selection cleared');
    rows = await listConnections(driver, ws, 'production');
    expect(rows[0]?.asset_ref).toBe('');
    expect(rows[0]?.status).toBe('connected');
  });
});

describe('push / scan / revoke', () => {
  it('push on a connected row with no pick answers needs_selection', async () => {
    await bindNativeConnection(driver, ws, 'github', 'production', '3131');
    const res = await post('/connect/github/push', { ws });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ status: 'needs_selection' });
  });

  it('scan on a disconnected workspace answers disconnected', async () => {
    const empty = (await db.createWorkspace('connect-server empty')).workspace_id;
    await grant(db, empty, owner, 'owner');
    const res = await post('/connect/github/scan', { ws: empty });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ status: 'disconnected' });
  });

  it('revoke disconnects and hands back the GitHub settings page, honestly', async () => {
    await bindNativeConnection(driver, ws, 'github', 'production', '4545');
    const res = await post('/connect/github/revoke', { ws });
    expect(res.status).toBe(200);
    const body = await asJson(res);
    expect(body.revoke_incomplete).toBe(false);
    expect(body.removal_url).toBe('https://github.com/settings/installations');
    expect(body.note).toContain('stays installed');
    const rows = await listConnections(driver, ws, 'production');
    expect(rows[0]?.status).toBe('disconnected');
  });

  it('unknown routes 404 and bad workspaces 400', async () => {
    expect((await post('/nope', { ws })).status).toBe(404);
    expect((await post('/connect/github/push', { ws: 'not-a-uuid' })).status).toBe(400);
  });
});

describe('CORS (loopback-scoped, for the Vite preview app)', () => {
  it('answers a preflight from the preview origin, and never grants X-Owner-Token', async () => {
    const res = await fetch(`${base}/connect/github/install`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:3000',
        'Access-Control-Request-Headers': 'x-owner-token, content-type',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');
    expect(res.headers.get('access-control-allow-headers')).toContain('Content-Type');
    // The deleted header is not in the grant even when the preflight asks for
    // it: the allow-list is what a browser is told it may send, so leaving the
    // name there would keep advertising a credential this service ignores.
    expect(res.headers.get('access-control-allow-headers')).not.toContain('Owner-Token');
    // No credentialed CORS: a cross-origin fetch of this service can never
    // carry `__Host-cvl_account`. See the applyCors docblock — this is why loopback
    // role-gated routes 401 in the Vite preview.
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('marks real answers from the preview origin, and stays silent for others', async () => {
    const ok = await fetch(`${base}/health`, { headers: { Origin: 'http://localhost:3000' } });
    expect(ok.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');
    const evil = await fetch(`${base}/health`, { headers: { Origin: 'https://evil.example' } });
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
    const none = await fetch(`${base}/health`);
    expect(none.headers.get('access-control-allow-origin')).toBeNull();
  });
});
