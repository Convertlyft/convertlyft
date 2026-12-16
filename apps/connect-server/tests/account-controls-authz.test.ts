import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { createNotification } from '../../../packages/db/src/notifications.ts';
import { signViewAs, VIEW_AS_COOKIE } from '../../web/view-as.mjs';
import { AUTHZ_ENV, as, grant, hs256Token, seedPrincipal, seedSentKeys, type Principal } from './authz-fixtures.ts';

/**
 * Admin A7 at connect-server's role gate (`lib/authz.ts` createRequireRole):
 *   - suspend (R16): soft = reads only; lock = nothing;
 *   - view-as (§4): a valid grant reads its one workspace as a read-only seat,
 *     never writes, never an owner-only read; a forged Supabase-shaped token
 *     (aud 'cvl-view-as') in the account cookie is refused 401.
 */

const VIEW_KEY = 'k'.repeat(40);
const ENV = { ...AUTHZ_ENV, VIEW_AS_SIGNING_KEY: VIEW_KEY };
const ADMIN = randomUUID();

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let otherWs: string;
let server: Server;
let base: string;
let owner: Principal;

const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });
const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
const funnels = async () => (await driver.query<{ n: number }>('select count(*)::int n from funnels where workspace_id = $1', [ws]))[0]!.n;
const addFunnel = (headers: Record<string, string>) =>
  post('/connect/funnels', { ws, action: 'create', name: 'A7', steps: [{ eventKey: 'pageview', pathContains: '/pricing' }, { eventKey: 'contact_click', pathContains: null }] }, headers);
const suspend = (kind: 'soft' | 'lock' | null) =>
  driver.exec(
    kind
      ? `update billing_accounts set suspended_at = now(), suspend_kind = $2, suspend_reason = 'test' where id = (select billing_account_id from workspaces where id = $1)`
      : `update billing_accounts set suspended_at = null, suspend_kind = null, suspend_reason = null where id = (select billing_account_id from workspaces where id = $1)`,
    kind ? [ws, kind] : [ws],
  );

async function viewAs(workspaceId = ws, { ended = false } = {}): Promise<Record<string, string>> {
  const jti = randomUUID();
  await driver.exec(
    `insert into view_as_grants (jti, actor_id, workspace_id, reason, entry_code_hash, expires_at, entered_at, ended_at)
     values ($1, $2, $3, 'ticket', $4, now() + interval '30 minutes', now(), case when $5 then now() end)`,
    [jti, ADMIN, workspaceId, `h-${jti}`, ended],
  );
  const token = signViewAs({ jti, actorId: ADMIN, workspaceId, exp: Math.floor(Date.now() / 1000) + 1800 }, VIEW_KEY);
  return { 'content-type': 'application/json', cookie: `${VIEW_AS_COOKIE}=${token}` };
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;
  otherWs = (await db.createWorkspace('other', 'https://b.example')).workspace_id;
  await seedSentKeys(db, driver, ws);
  owner = await seedPrincipal(db, 'owner@example.com');
  await grant(db, ws, owner, 'owner');
  server = createConnectServer({ env: ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});
beforeEach(async () => {
  await suspend(null);
});

describe('suspend at the connect role gate', () => {
  it('soft: the owner reads; a write is refused account_suspended and nothing is written', async () => {
    await suspend('soft');
    expect((await get(`/connect/funnels?ws=${ws}`, as(owner))).status).toBe(200);
    const before = await funnels();
    const res = await addFunnel(as(owner));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe('account_suspended');
    expect(await funnels()).toBe(before);
  });

  it('lock: even a read is refused account_locked', async () => {
    await suspend('lock');
    const res = await get(`/connect/funnels?ws=${ws}`, as(owner));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe('account_locked');
  });

  it('not suspended: the owner writes as before', async () => {
    expect((await addFunnel(as(owner))).status).toBe(200);
  });
});

/**
 * The reads that name no workspace (the bell, the board's `scope=all`) go
 * through `memberWorkspaces`, not `requireRole`, so the same rule is applied
 * there: a locked workspace drops out entirely, a soft one stays for reads only.
 */
describe('suspend across the account-wide reads (memberWorkspaces)', () => {
  const titles = async () =>
    ((await (await get('/connect/notifications', as(owner))).json()) as { items: { title: string }[] }).items
      .map((i) => i.title)
      .sort();
  const status = async (id: string) =>
    (await driver.query<{ status: string }>('select status from notifications where id = $1', [id]))[0]!.status;

  beforeAll(async () => {
    await grant(db, otherWs, owner, 'owner');
  });
  beforeEach(async () => {
    await driver.exec('delete from notifications');
  });

  it('lock: the bell shows nothing from the locked workspace', async () => {
    await createNotification(driver, { workspaceId: ws, recipientId: owner.userId, kind: 'crawl', title: 'locked', detail: null, link: null, failed: false, dedupeKey: 'l' });
    await createNotification(driver, { workspaceId: otherWs, recipientId: owner.userId, kind: 'crawl', title: 'open', detail: null, link: null, failed: false, dedupeKey: 'o' });
    await suspend('lock');
    expect(await titles()).toEqual(['open']);
  });

  it('soft: the bell still reads it, but a write leaves its items untouched', async () => {
    const soft = (await createNotification(driver, { workspaceId: ws, recipientId: owner.userId, kind: 'crawl', title: 'soft', detail: null, link: null, failed: false, dedupeKey: 's' }))!;
    const open = (await createNotification(driver, { workspaceId: otherWs, recipientId: owner.userId, kind: 'crawl', title: 'open', detail: null, link: null, failed: false, dedupeKey: 'o' }))!;
    await suspend('soft');
    expect(await titles()).toEqual(['open', 'soft']);
    expect((await post('/connect/notifications', { action: 'read', ids: [soft, open] }, as(owner))).status).toBe(200);
    expect((await post('/connect/notifications', { action: 'read_all' }, as(owner))).status).toBe(200);
    expect(await status(soft)).toBe('unread');
    expect(await status(open)).toBe('read');
  });

  it('THE CONTROL — not suspended, the same write lands', async () => {
    const id = (await createNotification(driver, { workspaceId: ws, recipientId: owner.userId, kind: 'crawl', title: 'fine', detail: null, link: null, failed: false, dedupeKey: 'f' }))!;
    expect((await post('/connect/notifications', { action: 'read', ids: [id] }, as(owner))).status).toBe(200);
    expect(await status(id)).toBe('read');
  });
});

describe('view-as at the connect role gate', () => {
  it('reads the granted workspace as a read-only seat', async () => {
    expect((await get(`/connect/funnels?ws=${ws}`, await viewAs())).status).toBe(200);
  });

  it('refuses another workspace, an owner-only read, any write and an ended grant', async () => {
    expect((await get(`/connect/funnels?ws=${otherWs}`, await viewAs())).status).toBe(403);
    expect((await get(`/connect/billing?ws=${ws}`, await viewAs())).status).toBe(403);
    const before = await funnels();
    expect((await addFunnel(await viewAs())).status).toBe(403);
    expect(await funnels()).toBe(before);
    expect((await get(`/connect/funnels?ws=${ws}`, await viewAs(ws, { ended: true }))).status).toBe(401);
  });

  it('a forged Supabase-shaped view-as token in the account cookie is 401', async () => {
    const forged = hs256Token({ aud: 'cvl-view-as', sub: owner.userId, email: owner.email, exp: Math.floor(Date.now() / 1000) + 600 });
    const res = await get(`/connect/funnels?ws=${ws}`, { cookie: `__Host-cvl_account=${forged}` });
    expect(res.status).toBe(401);
  });
});
