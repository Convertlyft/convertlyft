import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * Email updates: the viewer's own switches, one per kind of email (CVL-388 S22, owner Q15).
 *
 *   GET  /connect/digests/me?ws=                    { prefs } — the CALLER's own switches
 *   POST /connect/digests/me  { ws, category, enabled }  { prefs } — sets one of them
 *
 * MEMBER, not owner, on the write too: it changes the caller's own rows, which the unsubscribe link
 * already lets any recipient change with no role at all. What a member must never do is change
 * SOMEONE ELSE'S rows — no input here names a user, so none can.
 *
 * NO `Origin` HEADER IS SENT ANYWHERE IN THIS FILE — see `authz-fixtures.ts`.
 */

// CVL-519 S7c: Site reviews is on by default too (G13).
const DEFAULTS = { weekly_report: true, urgent_alerts: true, ready_for_you: true, daily_brief: false, getting_started: true, site_reviews: true };

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
let stranger: Principal;

const get = (headers: Record<string, string>) => fetch(`${base}/connect/digests/me?ws=${ws}`, { headers });
const post = (body: unknown, headers: Record<string, string>) =>
  fetch(`${base}/connect/digests/me`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const rows = () =>
  driver.query<{ user_id: string; category: string; enabled: boolean }>(
    `select user_id, category, enabled from email_prefs where workspace_id = $1 order by user_id, category`, [ws]);

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('digests', 'https://shop.example')).workspace_id;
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
  await driver.exec('DELETE FROM digest_email_prefs WHERE workspace_id = $1', [ws]);
  await driver.exec('DELETE FROM email_prefs WHERE workspace_id = $1', [ws]);
});

describe('GET /connect/digests/me', () => {
  it('no row is the default: everything on but the daily email', async () => {
    const res = await get(as(member));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ prefs: DEFAULTS });
  });

  it('reads the caller’s own rows only', async () => {
    await driver.exec(`insert into email_prefs (workspace_id, user_id, category, enabled) values ($1, $2, 'daily_brief', true)`, [ws, owner.userId]);
    expect(await (await get(as(owner))).json()).toEqual({ prefs: { ...DEFAULTS, daily_brief: true } });
    expect(await (await get(as(member))).json()).toEqual({ prefs: DEFAULTS });
  });

  it('refuses a non-member with 403 and an anonymous caller with 401', async () => {
    expect((await get(as(stranger))).status).toBe(403);
    expect((await get(as())).status).toBe(401);
  });
});

describe('POST /connect/digests/me', () => {
  it('a MEMBER turns one kind off and back on — and only their own row moves', async () => {
    let res = await post({ ws, category: 'weekly_report', enabled: false }, as(member));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ prefs: { ...DEFAULTS, weekly_report: false } });
    expect(await rows()).toEqual([{ user_id: member.userId, category: 'weekly_report', enabled: false }]);
    res = await post({ ws, category: 'weekly_report', enabled: true }, as(member));
    expect(await res.json()).toEqual({ prefs: DEFAULTS });
    expect(await rows()).toEqual([{ user_id: member.userId, category: 'weekly_report', enabled: true }]);
  });

  it('ignores any user named in the body: the caller is the only row it can write', async () => {
    await post({ ws, category: 'daily_brief', enabled: true, user_id: owner.userId }, as(member));
    expect(await rows()).toEqual([{ user_id: member.userId, category: 'daily_brief', enabled: true }]);
  });

  it('refuses a NON-MEMBER with 403, and writes nothing', async () => {
    expect((await post({ ws, category: 'weekly_report', enabled: false }, as(stranger))).status).toBe(403);
    expect(await rows()).toEqual([]);
  });

  it('refuses an anonymous caller with 401, and writes nothing', async () => {
    expect((await post({ ws, category: 'weekly_report', enabled: false }, as())).status).toBe(401);
    expect(await rows()).toEqual([]);
  });

  it('refuses an unknown kind (account emails cannot be switched off), a non-boolean, and a missing workspace', async () => {
    expect((await post({ ws, category: 'account', enabled: false }, as(owner))).status).toBe(400);
    expect((await post({ ws, category: 'weekly_report', enabled: 'no' }, as(owner))).status).toBe(400);
    expect((await post({ ws, subscribed: false }, as(owner))).status).toBe(400);
    expect((await post({ category: 'weekly_report', enabled: false }, as(owner))).status).toBe(400);
    expect(await rows()).toEqual([]);
  });
});
