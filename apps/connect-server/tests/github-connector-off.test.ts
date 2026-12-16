import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { GITHUB_CONNECTOR } from '../../../packages/db/src/features.ts';
import { createConnectServer } from '../server.ts';
import { bindNativeConnection, setConnectionAsset, type PgDriver } from '../lib/connections-store.ts';
import { localAskTools } from '../lib/ask-local.ts';
import { ASK_TOOL_NAMES } from '../lib/ask-tools.ts';
import { JWT_SECRET, grant, seedPrincipal } from './authz-fixtures.ts';

/**
 * Owner ruling 2026-10-14: "we don't have draft pull requests — remove GitHub as an option from the
 * connector". With the switch off (packages/db/src/features.ts), nobody — owner, browser or Ask — can
 * start a GitHub connection or open a pull request, even on a workspace that still holds a GitHub row.
 * The row itself is untouched, and the routes that let a past installation be removed still answer.
 */

const ENV = { CONNECT_STATE_SECRET: 'state-secret', PREVIEW_BASE_URL: 'http://localhost:3000', SUPABASE_JWT_SECRET: JWT_SECRET };

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
const authed: Record<string, string> = {};

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = (db as unknown as { driver: PgDriver }).driver;
  ws = (await db.createWorkspace('github off')).workspace_id;
  const owner = await seedPrincipal(db, 'owner@example.com');
  await grant(db, ws, owner, 'owner');
  authed.cookie = owner.cookie;
  server = createConnectServer({ env: ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // A workspace that connected GitHub before the ruling: its row stays, and is never offered.
  await bindNativeConnection(driver, ws, 'github', 'production', '4242');
  await setConnectionAsset(driver, ws, 'github', 'production', 'owner/site', 'owner/site', '4242');
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

const post = (path: string) =>
  fetch(`${base}${path}?ws=${ws}`, {
    method: 'POST',
    headers: { ...authed, 'content-type': 'application/json', origin: 'http://localhost:3000' },
    body: JSON.stringify({ ws, asset_ref: 'owner/site' }),
  });

describe('the GitHub connector is off', () => {
  it('is off in the product', () => {
    expect(GITHUB_CONNECTOR).toBe(false);
  });

  it.each(['/connect/github/install', '/connect/github/link', '/connect/github/asset', '/connect/github/push', '/connect/github/scan'])(
    'POST %s answers 404 for the owner, as if it did not exist',
    async (path) => {
      const res = await post(path);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'not_found' });
    },
  );

  it('the repository list answers 404', async () => {
    const res = await fetch(`${base}/connect/github/asset?ws=${ws}`, { headers: authed });
    expect(res.status).toBe(404);
  });

  it('the status read says nothing is linked, even with a stored row', async () => {
    const res = await fetch(`${base}/connect/github/status?ws=${ws}`, { headers: authed });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ row: null });
  });

  it('the stored row is kept, not deleted', async () => {
    const rows = await driver.query<{ provider: string; asset_ref: string }>(
      `select provider, asset_ref from connections where workspace_id = $1 and provider = 'github'`,
      [ws],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.asset_ref).toBe('owner/site');
  });

  it('a past installation can still be disconnected', async () => {
    const res = await post('/connect/github/revoke');
    expect(res.status).not.toBe(404);
  });

  it('Ask neither lists nor registers the GitHub tools', () => {
    expect(ASK_TOOL_NAMES).not.toContain('cvl_github_access');
    expect(ASK_TOOL_NAMES).not.toContain('cvl_queue_push');
    const names = localAskTools({}, fetch).map((t) => t.name);
    expect(names).not.toContain('cvl_github_access');
    expect(names).not.toContain('cvl_queue_push');
  });
});
