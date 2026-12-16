import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { readDeviceMarkToken } from '../../../packages/db/src/device-marks.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * Task 5 — "Mark this device as mine" (docs/design/errors-room-2026-09-25.md §9.4, Q10): the
 * 401/403/200 matrix for /connect/errors/device-marks. The list is a read (`member`); minting and
 * revoking are writes (`tasks`) — a mark takes a device's visits out of the workspace's counts, so a
 * seat that cannot triage issues cannot make them vanish either. Every refusal has a witness: a 403
 * that still minted or revoked a mark is the bug this file exists to catch.
 *
 * NO `Origin` HEADER IS SENT ANYWHERE IN THIS FILE — see `authz-fixtures.ts`.
 */

const SECRET = 'device-mark-routes-secret';
const PATH = '/connect/errors/device-marks';

let db: ConvertlyftDb;
let driver: PgDriver;
let wsA: string;
let wsNoSite: string;
let server: Server;
let base: string;
let bare: Server;
let bareBase: string;

let owner: Principal;
let member: Principal;
let tasker: Principal;
let stranger: Principal;
let ownerB: Principal;

const post = (b: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${b}${PATH}`, { method: 'POST', headers, body: JSON.stringify(body) });
const del = (query: string, headers: Record<string, string>) => fetch(`${base}${PATH}?${query}`, { method: 'DELETE', headers });
const get = (query: string, headers: Record<string, string>) => fetch(`${base}${PATH}?${query}`, { headers });

const markCount = async (ws: string): Promise<number> =>
  (await driver.query(`SELECT 1 FROM device_marks WHERE workspace_id = $1`, [ws])).length;

async function listen(env: Record<string, string>): Promise<[Server, string]> {
  const s = createConnectServer({ env, store: driver });
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const addr = s.address();
  return [s, `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`];
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  wsA = (await db.createWorkspace('theirs', 'https://www.shop-a.example/shop')).workspace_id;
  wsNoSite = (await db.createWorkspace('no site yet', null)).workspace_id;
  const wsB = (await db.createWorkspace('somebody else', 'https://b.example')).workspace_id;

  owner = await seedPrincipal(db, 'marks-owner@example.com');
  member = await seedPrincipal(db, 'marks-member@example.com');
  tasker = await seedPrincipal(db, 'marks-tasker@example.com');
  stranger = await seedPrincipal(db, 'marks-stranger@example.com');
  ownerB = await seedPrincipal(db, 'marks-owner-b@example.com');

  await grant(db, wsA, owner, 'owner');
  await grant(db, wsNoSite, owner, 'owner');
  await grant(db, wsA, member, 'member');
  await grant(db, wsA, tasker, 'member');
  await grant(db, wsB, ownerB, 'owner');
  await driver.exec(`UPDATE workspace_members SET rights = $2 WHERE user_id = $1`, [tasker.userId, ['tasks']]);

  [server, base] = await listen({ ...AUTHZ_ENV, CVL_DEVICE_MARK_SECRET: SECRET });
  [bare, bareBase] = await listen(AUTHZ_ENV);
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await new Promise<void>((resolve) => bare.close(() => resolve()));
  await db.close();
});

describe('POST — mint a mark (tasks)', () => {
  it('401 anonymous, 403 a stranger, another workspace’s owner and a plain member — and nothing is minted', async () => {
    const before = await markCount(wsA);
    expect((await post(base, { ws: wsA, label: 'x' }, anonymous)).status).toBe(401);
    expect((await post(base, { ws: wsA, label: 'x' }, as(stranger))).status).toBe(403);
    expect((await post(base, { ws: wsA, label: 'x' }, as(ownerB))).status).toBe(403);
    expect((await post(base, { ws: wsA, label: 'x' }, as(member))).status).toBe(403);
    expect(await markCount(wsA)).toBe(before);
  });

  it("200 for tasks: the mark, and a link to the site's own host carrying a token for this workspace", async () => {
    const res = await post(base, { ws: wsA, label: 'My phone' }, as(tasker));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { mark: { id: string; label: string; lastSeenAt: string | null }; link: string };
    expect(body.mark).toMatchObject({ label: 'My phone', lastSeenAt: null });
    const [origin, token] = body.link.split('/#cvl_mark=');
    expect(origin).toBe('https://www.shop-a.example');
    expect(readDeviceMarkToken(token!, SECRET)).toEqual({ workspaceId: wsA, markId: body.mark.id });
  });

  it('the owner may mint too', async () => {
    expect((await post(base, { ws: wsA, label: 'Laptop' }, as(owner))).status).toBe(200);
  });

  it('with no site address there is nowhere to send the link — 409, nothing minted', async () => {
    const res = await post(base, { ws: wsNoSite, label: 'x' }, as(owner));
    expect(res.status).toBe(409);
    expect(await markCount(wsNoSite)).toBe(0);
  });

  it('with no signing secret on this deployment — 503, nothing minted', async () => {
    const before = await markCount(wsA);
    const res = await post(bareBase, { ws: wsA, label: 'x' }, as(owner));
    expect(res.status).toBe(503);
    // Owner-facing: plain words, nothing about how we host it.
    expect(await res.json()).toEqual({ error: 'Marking a device is not available yet.' });
    expect(await markCount(wsA)).toBe(before);
  });

  it('a bad workspace id is a 400 ahead of any role check', async () => {
    expect((await post(base, { ws: 'not-a-uuid', label: 'x' }, as(tasker))).status).toBe(400);
  });
});

describe('GET — the list (member)', () => {
  it('401 anonymous, 403 a stranger and another workspace’s owner, 200 a plain member — and no token is ever listed', async () => {
    expect((await get(`ws=${wsA}`, anonymous)).status).toBe(401);
    expect((await get(`ws=${wsA}`, as(stranger))).status).toBe(403);
    expect((await get(`ws=${wsA}`, as(ownerB))).status).toBe(403);
    const res = await get(`ws=${wsA}`, as(member));
    expect(res.status).toBe(200);
    const text = await res.text();
    const { marks } = JSON.parse(text) as { marks: Array<{ id: string; label: string }> };
    expect(marks.length).toBeGreaterThan(0);
    expect(text).not.toContain('cvl_mark');
    expect(Object.keys(marks[0]!).sort()).toEqual(['createdAt', 'id', 'label', 'lastSeenAt']);
  });
});

describe('DELETE — revoke (tasks)', () => {
  it('403 for a plain member (the mark stands), 200 for tasks (it is gone from the list), 404 after', async () => {
    const minted = (await (await post(base, { ws: wsA, label: 'Old phone' }, as(tasker))).json()) as { mark: { id: string } };
    const id = minted.mark.id;
    expect((await del(`ws=${wsA}&id=${id}`, anonymous)).status).toBe(401);
    expect((await del(`ws=${wsA}&id=${id}`, as(member))).status).toBe(403);
    expect((await del(`ws=${wsA}&id=${id}`, as(ownerB))).status).toBe(403);
    const [standing] = await driver.query<{ revoked_at: string | null }>(`SELECT revoked_at FROM device_marks WHERE id = $1`, [id]);
    expect(standing!.revoked_at).toBeNull();
    expect((await del(`ws=${wsA}&id=${id}`, as(tasker))).status).toBe(200);
    const listed = (await (await get(`ws=${wsA}`, as(member))).json()) as { marks: Array<{ id: string }> };
    expect(listed.marks.map((m) => m.id)).not.toContain(id);
    expect((await del(`ws=${wsA}&id=${id}`, as(tasker))).status).toBe(404);
  });

  it('a missing or malformed id is a 400', async () => {
    expect((await del(`ws=${wsA}`, as(tasker))).status).toBe(400);
    expect((await del(`ws=${wsA}&id=nope`, as(tasker))).status).toBe(400);
  });
});
