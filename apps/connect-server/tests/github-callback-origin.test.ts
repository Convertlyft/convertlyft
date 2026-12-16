import { vi, afterAll, beforeAll, describe, expect, it } from 'vitest';

// The GitHub connector is OFF in the product (owner ruling 2026-10-14; packages/db/src/features.ts).
// This file pins the dormant code behind it, so it runs with the switch on;
// github-connector-off.test.ts pins what the product does with it off.
vi.mock('../../../packages/db/src/features.ts', () => ({ GITHUB_CONNECTOR: true }));
import { generateKeyPairSync } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import { createInstallState } from '../lib/github-install.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { JWT_SECRET, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * OBS-38(c) — the install callback sent everyone to `localhost:3000`.
 *
 * `previewBaseUrl` defaults to `http://localhost:3000`, and the local preview
 * answers on `http://127.0.0.1:3000` just as happily. Those are DIFFERENT
 * ORIGINS to a browser, so somebody working on 127.0.0.1 completed the GitHub
 * install and was returned to an origin holding none of their per-origin state:
 * the dashboard sign-in session (localStorage, `internals/auth.js`) does not
 * cross origins, so the reward for connecting GitHub was a signed-out dashboard.
 *
 * WHY NOT PUT THE ORIGIN IN THE STATE. That was the obvious fix and it is the
 * wrong one here: `state` is `workspaceId.issuedAt.digest`, split on '.' and
 * rejected unless it has exactly three parts — and `127.0.0.1:3000` is made of
 * dots. Adding a field means re-cutting a signed token format, inventing an
 * escaping rule for the delimiter, and invalidating every state already in
 * flight, all for a local-preview convenience. Not worth touching a signature
 * for.
 *
 * WHAT IT DOES INSTEAD. The browser that will be redirected is the same one
 * that just called `POST /connect/github/install` to start the flow, and that
 * request carries an `Origin`. The service remembers it — but only when it is
 * one of the two allowlisted preview spellings, so it can never name anywhere
 * new. In memory, per instance.
 *
 * THE WRITER MOVED. It used to be `GET /connect/local-token`, the route that
 * handed the browser the `X-Owner-Token` secret; that route is deleted with the
 * secret (`docs/DESIGN.md` §7.2). `install` is the better signal anyway: it is
 * the request that actually causes the redirect, and it is recorded only after
 * the role check passes, so no unauthenticated caller can steer where a later
 * callback lands.
 *
 * AND ONLY WHEN THE DEFAULT IS IN PLAY. A deployment sets PREVIEW_BASE_URL; a
 * configured value always wins, so nothing about staging or production moves.
 */

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const BASE_ENV = {
  SUPABASE_JWT_SECRET: JWT_SECRET,
  CONNECT_STATE_SECRET: 'state-secret',
  CONVERTLYFT_GITHUB_APP_ID: '12345',
  CONVERTLYFT_GITHUB_PRIVATE_KEY_BASE64: Buffer.from(
    privateKey.export({ type: 'pkcs8', format: 'pem' }),
  ).toString('base64'),
  CONVERTLYFT_GITHUB_APP_SLUG: 'convertlyft-test',
  CONVERTLYFT_GITHUB_CLIENT_ID: 'cid',
  CONVERTLYFT_GITHUB_CLIENT_SECRET: 'csecret',
};

/** Enough of GitHub for the callback: the code exchange and the ownership list. */
const fakeGitHub = (() => async (url: string) => {
  const u = String(url);
  if (u.includes('/login/oauth/access_token')) return { ok: true, json: async () => ({ access_token: 'u2s' }) };
  if (u.includes('/user/installations')) return { ok: true, json: async () => ({ installations: [{ id: 555 }] }) };
  throw new Error(`unexpected fetch: ${u}`);
}) as unknown as () => typeof fetch;

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let owner: Principal;
const servers: Server[] = [];

/** A server plus its base url. Each case needs its own: the remembered origin
 *  is per instance, which is the point. */
async function boot(env: Record<string, string>): Promise<string> {
  const server = createConnectServer({ env, store: driver, fetchImpl: fakeGitHub() });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Start an install the way the browser does, from `origin`. This is what
 *  records the origin the callback later returns to. */
async function startInstall(base: string, origin?: string): Promise<Response> {
  return fetch(`${base}/connect/github/install`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: owner.cookie,
      ...(origin ? { Origin: origin } : {}),
    },
    body: JSON.stringify({ ws }),
  });
}

/** Drive the install callback and hand back the Location it redirects to. */
async function callbackLocation(base: string, env: Record<string, string>): Promise<string> {
  const state = createInstallState(ws, owner.userId, Date.now(), env);
  const res = await fetch(
    `${base}/connect/github/callback?installation_id=555&code=abc&state=${encodeURIComponent(state!)}`,
    { redirect: 'manual', headers: { cookie: owner.cookie } },
  );
  expect(res.status).toBe(302);
  return res.headers.get('location') ?? '';
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = (db as unknown as { driver: PgDriver }).driver;
  ws = (await db.createWorkspace('callback origin')).workspace_id;
  owner = await seedPrincipal(db, 'owner@callback.test');
  await grant(db, ws, owner, 'owner');
});

afterAll(async () => {
  for (const server of servers) await new Promise((resolve) => server.close(resolve));
});

describe('the callback returns to the origin the owner was actually browsing', () => {
  it('sends them back to 127.0.0.1 when that is where they started the install', async () => {
    const base = await boot(BASE_ENV);
    expect((await startInstall(base, 'http://127.0.0.1:3000')).status).toBe(200);
    expect(await callbackLocation(base, BASE_ENV)).toBe(`http://127.0.0.1:3000/#/channels?ws=${ws}&github=connected`);
  });

  it('sends them back to localhost when that is where they started it', async () => {
    const base = await boot(BASE_ENV);
    expect((await startInstall(base, 'http://localhost:3000')).status).toBe(200);
    expect(await callbackLocation(base, BASE_ENV)).toBe(`http://localhost:3000/#/channels?ws=${ws}&github=connected`);
  });

  it('falls back to the documented default when no install was started here', async () => {
    const base = await boot(BASE_ENV);
    expect(await callbackLocation(base, BASE_ENV)).toBe(`http://localhost:3000/#/channels?ws=${ws}&github=connected`);
  });

  it('a CONFIGURED PREVIEW_BASE_URL always wins — deployments do not move', async () => {
    const env = { ...BASE_ENV, PREVIEW_BASE_URL: 'https://app.convertlyft.example' };
    const base = await boot(env);
    // Same install a local browser would start; it must change nothing here.
    expect((await startInstall(base, 'http://127.0.0.1:3000')).status).toBe(200);
    expect(await callbackLocation(base, env)).toBe(`https://app.convertlyft.example/#/channels?ws=${ws}&github=connected`);
  });

  it('remembers only the two allowlisted preview origins, never an arbitrary one', async () => {
    const base = await boot(BASE_ENV);
    // The install SUCCEEDS — nothing refuses an Origin here — and the origin is
    // still not recorded, because the allowlist is checked at the write.
    expect((await startInstall(base, 'http://evil.example')).status).toBe(200);
    expect(await callbackLocation(base, BASE_ENV)).toBe(`http://localhost:3000/#/channels?ws=${ws}&github=connected`);
  });

  it('records nothing from a caller the role gate refuses', async () => {
    const base = await boot(BASE_ENV);
    const res = await fetch(`${base}/connect/github/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Origin: 'http://127.0.0.1:3000' },
      body: JSON.stringify({ ws }),
    });
    expect(res.status).toBe(401);
    expect(await callbackLocation(base, BASE_ENV)).toBe(`http://localhost:3000/#/channels?ws=${ws}&github=connected`);
  });
});
