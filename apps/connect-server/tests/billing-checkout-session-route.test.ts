import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * `GET /connect/billing/checkout-session?ws=&id=cs_…` (owner, 2026-10-23): the amount a completed Checkout
 * actually charged, read from Stripe, so the room can hand Google Ads the real Purchase value. Owner only,
 * like the checkout it reads back; only a PAID session of THIS workspace answers.
 */
const STRIPE_ENV = { ...AUTHZ_ENV, CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: 'whsec_localonly_0000000000000000' };

let db: ConvertlyftDb;
let ws: string;
let other: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
const asked: string[] = [];
const SESSIONS: Record<string, Record<string, unknown>> = {};

const get = (q: string, headers: Record<string, string>) => fetch(`${base}/connect/billing/checkout-session?${q}`, { headers });

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  ws = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;
  other = (await db.createWorkspace('elsewhere', 'https://b.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  SESSIONS.cs_paid = { id: 'cs_paid', status: 'complete', payment_status: 'paid', amount_total: 4900, currency: 'usd', metadata: { workspace_id: ws } };
  SESSIONS.cs_open = { id: 'cs_open', status: 'open', payment_status: 'unpaid', amount_total: 4900, currency: 'usd', metadata: { workspace_id: ws } };
  SESSIONS.cs_theirs = { id: 'cs_theirs', status: 'complete', payment_status: 'paid', amount_total: 9900, currency: 'usd', metadata: { workspace_id: other } };
  const fetchImpl = (async (url: string | URL | Request) => {
    const id = String(url).split('/checkout/sessions/')[1] ?? '';
    asked.push(id);
    return SESSIONS[id] ? new Response(JSON.stringify(SESSIONS[id]), { status: 200 }) : new Response('{"error":{"message":"No such session"}}', { status: 404 });
  }) as unknown as typeof fetch;
  server = createConnectServer({ env: STRIPE_ENV, store: db.rawDriver() as unknown as PgDriver, fetchImpl, paidPlansOpen: true });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

describe('GET /connect/billing/checkout-session', () => {
  it('answers the owner with what a paid session of this workspace charged', async () => {
    const res = await get(`ws=${ws}&id=cs_paid`, as(owner));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id: 'cs_paid', amount_total: 4900, currency: 'usd' });
  });

  it('refuses a member 403 and an anonymous caller 401 before Stripe is asked', async () => {
    asked.length = 0;
    expect((await get(`ws=${ws}&id=cs_paid`, as(member))).status).toBe(403);
    expect((await get(`ws=${ws}&id=cs_paid`, anonymous)).status).toBe(401);
    expect(asked).toEqual([]);
  });

  it('a malformed id is 400 and never reaches Stripe', async () => {
    asked.length = 0;
    expect((await get(`ws=${ws}&id=../customers`, as(owner))).status).toBe(400);
    expect(asked).toEqual([]);
  });

  it('an unpaid session, another workspace’s session or an unknown one is 404', async () => {
    for (const id of ['cs_open', 'cs_theirs', 'cs_missing']) {
      expect((await get(`ws=${ws}&id=${id}`, as(owner))).status, id).toBe(404);
    }
  });
});
