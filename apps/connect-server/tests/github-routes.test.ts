/**
 * THE GATE BOUNDARY, held after the extraction that moved these two routes out
 * of `server.ts` and into `lib/github-routes.ts`.
 *
 * Every other route on this service resolves the caller's role from a
 * `__Host-cvl_account` cookie. These two cannot: the caller is github.com, which has no
 * session with us. So the property under test is a PAIR, and testing either half
 * alone would miss the failure the other half causes:
 *
 *   the webhook answers WITH NO SESSION OF OURS   — else the integration breaks
 *   and it still verifies GitHub's HMAC          — else the door is open
 *
 * Get the first wrong and installations silently stop reaching us. Get the
 * second wrong and anyone on the internet can disconnect a customer.
 */
import { vi, afterAll, beforeAll, describe, expect, it } from 'vitest';

// The GitHub connector is OFF in the product (owner ruling 2026-10-14; packages/db/src/features.ts).
// This file pins the dormant code behind it, so it runs with the switch on;
// github-connector-off.test.ts pins what the product does with it off.
vi.mock('../../../packages/db/src/features.ts', () => ({ GITHUB_CONNECTOR: true }));
import { createHmac, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { createConnectServer } from '../server.ts';
import { createInstallState } from '../lib/github-install.ts';
import { JWT_SECRET, accountCookie, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

const ENV = {
  // Present so the stranger's cookie below is a VERIFIABLE one. A cookie the
  // service cannot verify would prove nothing: the webhook has to ignore a
  // cookie it could have read, not one it would have rejected anyway.
  SUPABASE_JWT_SECRET: JWT_SECRET,
  CONNECT_STATE_SECRET: 'state-secret',
  CONVERTLYFT_GITHUB_WEBHOOK_SECRET: 'whsec',
  PREVIEW_BASE_URL: 'http://localhost:3000',
};

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
  ws = (await db.createWorkspace('github routes', 'https://site.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@github-routes.test');
  await grant(db, ws, owner, 'owner');
  server = createConnectServer({ env: ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

/** `res.json()` is `unknown` under strict TS, which is correct — a response body
 *  is not typed by the fetch API. Named here so each assertion says what it
 *  expects rather than every call site widening the check. */
type Json = Record<string, any>;
const asJson = async (res: Response): Promise<Json> => (await res.json()) as Json;

const sign = (body: string): string =>
  `sha256=${createHmac('sha256', 'whsec').update(body).digest('hex')}`;

const hook = (body: string, headers: Record<string, string>) =>
  fetch(`${base}/connect/github/webhook`, { method: 'POST', headers, body });

describe('the webhook is reachable with NO session of ours', () => {
  it('accepts a correctly signed delivery carrying no cookie at all', async () => {
    const body = JSON.stringify({ action: 'deleted', installation: { id: 4242 } });
    const res = await hook(body, {
      'content-type': 'application/json',
      'x-hub-signature-256': sign(body),
      'x-github-event': 'installation',
    });
    // Not 401. github.com has no `__Host-cvl_account` cookie and cannot be given one,
    // so a 401 here means the route gained a role check and the integration is
    // dead. Its gate is the HMAC below, and that is the whole of it.
    expect(res.status).toBe(200);
    expect((await asJson(res)).ok).toBe(true);
  });

  /**
   * WAS `is unaffected by a WRONG owner token, because it never reads one` — it
   * sent `x-owner-token: definitely-wrong` and asserted 200. That assertion is
   * now true of every route in the service and says nothing about this one, and
   * the header itself is deleted (`docs/DESIGN.md` §7.2), so this case is the
   * version that still has teeth: a cookie for a REAL account with NO membership
   * anywhere must also change nothing, because this route must not consult one.
   */
  it('is unaffected by a signed-in stranger\'s cookie, because it never reads one', async () => {
    const body = JSON.stringify({ action: 'deleted', installation: { id: 4242 } });
    const stranger = accountCookie(randomUUID(), 'stranger@nowhere.test');
    const res = await hook(body, {
      'content-type': 'application/json',
      cookie: stranger,
      'x-hub-signature-256': sign(body),
      'x-github-event': 'installation',
    });
    expect(res.status).toBe(200);
  });
});

describe('and it still verifies GitHub HMAC', () => {
  it('refuses a body with no signature', async () => {
    const body = JSON.stringify({ action: 'deleted', installation: { id: 1 } });
    const res = await hook(body, { 'content-type': 'application/json', 'x-github-event': 'installation' });
    expect(res.status).toBe(401);
    expect((await asJson(res)).error).toBe('bad_signature');
  });

  it('refuses a wrong signature', async () => {
    const body = JSON.stringify({ action: 'deleted', installation: { id: 1 } });
    const res = await hook(body, {
      'content-type': 'application/json',
      'x-hub-signature-256': 'sha256=' + '0'.repeat(64),
      'x-github-event': 'installation',
    });
    expect(res.status).toBe(401);
  });

  it('refuses a signature computed over a DIFFERENT body — the raw bytes are what is signed', async () => {
    // The check that catches a handler reading a re-serialised body rather than
    // the bytes GitHub actually signed.
    const signed = JSON.stringify({ action: 'deleted', installation: { id: 1 } });
    const sent = JSON.stringify({ action: 'deleted', installation: { id: 9999 } });
    const res = await hook(sent, {
      'content-type': 'application/json',
      'x-hub-signature-256': sign(signed),
      'x-github-event': 'installation',
    });
    expect(res.status).toBe(401);
  });
});

describe('the install callback is outside the owner-token gate, and carries its own', () => {
  it('refuses a callback with no signed state, without an owner token being involved', async () => {
    const res = await fetch(`${base}/connect/github/callback?installation_id=555`, { redirect: 'manual' });
    // A redirect back to the page carrying the reason — not a 401.
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('github=error&reason=bad_state');
  });

  it('refuses a non-numeric installation id before looking at anything else', async () => {
    const res = await fetch(`${base}/connect/github/callback?installation_id=../etc`, { redirect: 'manual' });
    expect(res.headers.get('location')).toContain('reason=bad_installation');
  });

  it('accepts a validly signed state far enough to reach the ownership check', async () => {
    const state = createInstallState(ws, owner.userId, Date.now(), ENV) ?? '';
    // The owner's own browser, back from github.com, carrying its session.
    const res = await fetch(
      `${base}/connect/github/callback?installation_id=555&state=${encodeURIComponent(state)}`,
      { redirect: 'manual', headers: { cookie: owner.cookie } },
    );
    // Past the state gate — it fails at ownership because no OAuth code was
    // presented, which is the fail-closed branch and not a state rejection.
    const location = res.headers.get('location') ?? '';
    expect(location).not.toContain('bad_state');
    expect(location).toContain('github=error&reason=unverified');
  });

  // Connections redesign (app audit 2026-09-30): the return used to carry no
  // site, so the browser landed on the first site in its list and showed GitHub's
  // outcome over another site's row. Once the signed state has named the site,
  // the redirect names it too.
  it('names the site the signed state carried, once the state has been verified', async () => {
    const state = createInstallState(ws, owner.userId, Date.now(), ENV) ?? '';
    // The owner's own browser, back from github.com, carrying its session.
    const res = await fetch(
      `${base}/connect/github/callback?installation_id=555&state=${encodeURIComponent(state)}`,
      { redirect: 'manual', headers: { cookie: owner.cookie } },
    );
    const location = res.headers.get('location') ?? '';
    expect(location).toContain(`/#/channels?ws=${ws}&github=error&reason=unverified`);
  });

  it('names no site when the state could not be verified — it is not known', async () => {
    const res = await fetch(`${base}/connect/github/callback?installation_id=555&state=forged`, { redirect: 'manual' });
    const location = res.headers.get('location') ?? '';
    expect(location).toContain('/#/channels?github=error&reason=bad_state');
    expect(location).not.toContain('ws=');
  });
});

describe('the owner gate is still in front of everything else', () => {
  it('refuses an owner-gated github route with no token', async () => {
    const res = await fetch(`${base}/connect/github/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ws }),
    });
    expect(res.status).toBe(401);
  });
});
