import { vi, afterAll, beforeAll, describe, expect, it } from 'vitest';

// The GitHub connector is OFF in the product (owner ruling 2026-10-14; packages/db/src/features.ts).
// This file pins the dormant code behind it, so it runs with the switch on;
// github-connector-off.test.ts pins what the product does with it off.
vi.mock('../../../packages/db/src/features.ts', () => ({ GITHUB_CONNECTOR: true }));
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import { bindNativeConnection, setConnectionAsset, type PgDriver } from '../lib/connections-store.ts';
import { JWT_SECRET, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * OBS-38(b) — `GET /connect/github/status`.
 *
 * The GitHub card had no live read of its own. It took its row from the
 * dashboard's `/connections`, which is a 30-second TTL cache, and read it once
 * on mount — so the moment after the install callback redirected back, the page
 * showed the green "GitHub is connected" banner and a "Not connected" chip at
 * the same time, and kept showing it until someone reloaded.
 *
 * The two Google cards never had that problem because they poll
 * `/connect/channels` on this service every five seconds, uncached. This is the
 * same thing for the native provider: one live row, read in the environment
 * this service actually writes.
 *
 * Read-only by construction — it never reconciles, never mints, never writes.
 */

const ENV = {
  CONNECT_STATE_SECRET: 'state-secret',
  PREVIEW_BASE_URL: 'http://localhost:3000',
  SUPABASE_JWT_SECRET: JWT_SECRET,
};

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let emptyWs: string;
let server: Server;
let base: string;

/**
 * SINCE PHASE 2 this read also resolves `(user, workspace) -> role` and needs
 * `member`, so every request carries an account cookie as well as the shared
 * secret. What the refusals are worth is `github-authz.test.ts`; this file is
 * about what the card reads, for somebody entitled to read it. `cookie` is
 * filled in by `beforeAll`, once the account it names exists.
 */
const authed: Record<string, string> = {};
let owner: Principal;
const status = (query: string, headers: Record<string, string> = authed) =>
  fetch(`${base}/connect/github/status${query}`, { headers });

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = (db as unknown as { driver: PgDriver }).driver;
  ws = (await db.createWorkspace('github status')).workspace_id;
  emptyWs = (await db.createWorkspace('nothing connected')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, emptyWs, owner, 'owner');
  authed.cookie = owner.cookie;
  server = createConnectServer({ env: ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  await bindNativeConnection(driver, ws, 'github', 'production', '4242');
  await setConnectionAsset(driver, ws, 'github', 'production', 'owner/site', 'owner/site', '4242');
  // The stale development row that made the card say "Not connected".
  await driver.exec(
    `insert into connections (workspace_id, provider, environment, custody, status)
     values ($1, 'github', 'development', 'native', 'disconnected')`,
    [ws],
  );
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('GET /connect/github/status', () => {
  it('is role gated like every other action on this service, and X-Owner-Token buys nothing', async () => {
    expect((await status(`?ws=${ws}`, {})).status).toBe(401);
    // Revert guard: the deleted secret must not become an identity again.
    expect((await status(`?ws=${ws}`, { 'X-Owner-Token': 'owner-token' })).status).toBe(401);
  });

  it('refuses a missing or malformed workspace', async () => {
    expect((await status('')).status).toBe(400);
    expect((await status('?ws=not-a-uuid')).status).toBe(400);
  });

  it('answers the row this service itself writes, in its own environment', async () => {
    const res = await status(`?ws=${ws}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.row).toMatchObject({
      provider: 'github',
      status: 'connected',
      environment: 'production',
      asset_ref: 'owner/site',
      asset_label: 'owner/site',
    });
    // The development row exists and must not be what the card sees.
    expect(body.row.environment).not.toBe('development');
  });

  it('never returns the installation id — the card has no use for it', async () => {
    const body = (await (await status(`?ws=${ws}`)).json()) as Record<string, any>;
    expect(body.row.account_ref).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('4242');
  });

  it('answers a null row — not a 404 — when nothing is connected', async () => {
    const res = await status(`?ws=${emptyWs}`);
    expect(res.status).toBe(200);
    expect((await res.json()) as Record<string, any>).toEqual({ row: null });
  });
});
