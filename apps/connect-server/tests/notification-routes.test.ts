import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createNotification } from '../../../packages/db/src/notifications.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * #7 — the bell and "What to send where" (app touch-ups 2026-10-11).
 *
 *   GET  /connect/notifications?filter=&before=&limit=   the CALLER's items across the sites they are on
 *   POST /connect/notifications { action, ids }           read / unread / dismiss / read_all — own items only
 *   GET  /connect/notifications/prefs?ws=                 the caller's grid for one site
 *   POST /connect/notifications/prefs { ws, event, channel, enabled }
 *
 * The person is the verified account, never an id in the request; prefs are the caller's own row, so
 * a member may change them (as /connect/digests/me). In-app cannot be switched off.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let wsA: string;
let wsB: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
let stranger: Principal;

const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });
const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const item = (who: Principal, ws: string, title: string, failed = false) =>
  createNotification(driver, { workspaceId: ws, recipientId: who.userId, kind: 'crawl', title, detail: null, link: null, failed, dedupeKey: `${title}:${Math.random()}` });

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  wsA = (await db.createWorkspace('shop-a', 'https://shop-a.example')).workspace_id;
  wsB = (await db.createWorkspace('shop-b', 'https://shop-b.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  stranger = await seedPrincipal(db, 'stranger@example.com');
  await grant(db, wsA, owner, 'owner');
  await grant(db, wsB, owner, 'owner');
  await grant(db, wsA, member, 'member');
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});
beforeEach(async () => {
  await driver.exec('delete from notifications; delete from notification_prefs');
});

describe('GET /connect/notifications', () => {
  it('the caller’s own items, across their sites, newest first, each naming its site, with the unread count', async () => {
    await item(owner, wsA, 'on a');
    await item(owner, wsB, 'on b');
    await item(member, wsA, 'not mine');
    const res = await get('/connect/notifications', as(owner));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.unread).toBe(2);
    expect(body.items.map((i: { title: string }) => i.title).sort()).toEqual(['on a', 'on b']);
    expect(body.items.map((i: { workspaceName: string }) => i.workspaceName).sort()).toEqual(['shop-a', 'shop-b']);
  });

  it('filters failed', async () => {
    await item(owner, wsA, 'fine');
    await item(owner, wsA, 'stopped', true);
    const body = (await (await get('/connect/notifications?filter=failed', as(owner))).json()) as any;
    expect(body.items.map((i: { title: string }) => i.title)).toEqual(['stopped']);
  });

  it('refuses an anonymous caller', async () => {
    expect((await get('/connect/notifications', as())).status).toBe(401);
  });

  it('a person with no sites gets an empty bell, not an error', async () => {
    const body = (await (await get('/connect/notifications', as(stranger))).json()) as any;
    expect(body).toEqual({ items: [], next: null, unread: 0 });
  });
});

describe('POST /connect/notifications', () => {
  it('marks read, unread and dismissed — the caller’s own only', async () => {
    const mine = (await item(owner, wsA, 'mine'))!;
    const theirs = (await item(member, wsA, 'theirs'))!;
    let res = await post('/connect/notifications', { action: 'read', ids: [mine, theirs] }, as(owner));
    expect(res.status).toBe(200);
    expect((await res.json() as any).unread).toBe(0);
    const [t] = await driver.query<{ status: string }>(`select status from notifications where id = $1`, [theirs]);
    expect(t!.status).toBe('unread');
    res = await post('/connect/notifications', { action: 'unread', ids: [mine] }, as(owner));
    expect((await res.json() as any).unread).toBe(1);
    await post('/connect/notifications', { action: 'dismiss', ids: [mine] }, as(owner));
    expect((await (await get('/connect/notifications', as(owner))).json() as any).items).toEqual([]);
  });

  it('marks all read', async () => {
    await item(owner, wsA, 'one');
    await item(owner, wsB, 'two');
    const res = await post('/connect/notifications', { action: 'read_all' }, as(owner));
    expect((await res.json() as any).unread).toBe(0);
  });

  it('refuses an unknown action or ids that are not ids', async () => {
    expect((await post('/connect/notifications', { action: 'delete_everything' }, as(owner))).status).toBe(400);
    expect((await post('/connect/notifications', { action: 'read', ids: ["1' or 1=1"] }, as(owner))).status).toBe(400);
  });
});

describe('/connect/notifications/prefs', () => {
  it('reads the default grid: in-app on, the rest off', async () => {
    const body = (await (await get(`/connect/notifications/prefs?ws=${wsA}`, as(member))).json()) as any;
    expect(body.prefs.brief_ready).toEqual({ in_app: true, email: false, telegram: false });
    expect(Object.keys(body.prefs)).toEqual(['brief_ready', 'crawl_done', 'rank_done', 'backlinks_done', 'broken_findings', 'job_failed']);
  });

  it('a member sets their own switch; nobody else’s moves', async () => {
    const res = await post('/connect/notifications/prefs', { ws: wsA, event: 'crawl_done', channel: 'telegram', enabled: true, user_id: owner.userId }, as(member));
    expect(res.status).toBe(200);
    expect((await res.json() as any).prefs.crawl_done.telegram).toBe(true);
    const rows = await driver.query<{ user_id: string }>(`select user_id from notification_prefs`);
    expect(rows).toEqual([{ user_id: member.userId }]);
  });

  it('in-app stays on, and nonsense is refused', async () => {
    expect((await post('/connect/notifications/prefs', { ws: wsA, event: 'crawl_done', channel: 'in_app', enabled: false }, as(member))).status).toBe(400);
    expect((await post('/connect/notifications/prefs', { ws: wsA, event: 'everything', channel: 'email', enabled: true }, as(member))).status).toBe(400);
    expect((await post('/connect/notifications/prefs', { ws: wsA, event: 'crawl_done', channel: 'email', enabled: 'yes' }, as(member))).status).toBe(400);
  });

  it('a non-member cannot read or write a site’s prefs', async () => {
    expect((await get(`/connect/notifications/prefs?ws=${wsA}`, as(stranger))).status).toBe(403);
    expect((await post('/connect/notifications/prefs', { ws: wsA, event: 'crawl_done', channel: 'email', enabled: true }, as(stranger))).status).toBe(403);
  });
});
