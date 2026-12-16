import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PT27 — YOUR SITE'S TYPE, from the Page types room and Settings → This site.
 *
 *   GET  /connect/page-types/site-type ?ws        any member: {siteType: {type, status, candidates, reason,
 *                                                  setBy, setByUser, setByLabel} | null}
 *   POST /connect/page-types/site-type {ws, type} the tasks right: Confirmed, set by you or a teammate
 *
 * The write is the same right as a page type's (PT8): anonymous 401, a stranger 403, a member without
 * `tasks` 403 — nothing moves — and the owner or a member holding `tasks` 200. No answer carries the
 * job's internal columns (the mix, the question asked and its answer).
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
let tasker: Principal;
let stranger: Principal;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const URL_PATH = '/connect/page-types/site-type';
const post = (body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${URL_PATH}`, { method: 'POST', headers, body: JSON.stringify(body) });

async function row() {
  const [r] = await driver.query<Json>(`select status, type, set_by, set_by_user::text from site_types where workspace_id = $1`, [ws]);
  return r ?? null;
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('site type', 'https://a.example')).workspace_id;
  owner = await seedPrincipal(db, 'st-owner@example.com');
  member = await seedPrincipal(db, 'st-member@example.com');
  tasker = await seedPrincipal(db, 'st-tasker@example.com');
  stranger = await seedPrincipal(db, 'st-stranger@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  await grant(db, ws, tasker, 'member');
  await driver.exec(`update workspace_members set rights = $2 where user_id = $1`, [tasker.userId, ['tasks']]);
  await driver.exec(
    `insert into site_types (workspace_id, status, candidates, reason, mix, asked_mix, asked_type)
     values ($1, 'needs_you', array['service', 'lead_gen'], 'It has 11 service pages.', '{"pages": 15}', '{"pages": 15}', 'shop')`, [ws]);
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

describe('GET /connect/page-types/site-type', () => {
  it('any member reads it, with no internal column; a stranger cannot', async () => {
    const res = await fetch(`${base}${URL_PATH}?ws=${ws}`, { headers: as(member) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body).toEqual({
      siteType: { type: null, status: 'needs_you', candidates: ['service', 'lead_gen'], reason: 'It has 11 service pages.', setBy: 'system', setByUser: null, setByLabel: null },
    });
    expect(JSON.stringify(body)).not.toMatch(/mix|asked/);
    expect((await fetch(`${base}${URL_PATH}?ws=${ws}`, { headers: as(stranger) })).status).toBe(403);
  });
});

describe('POST /connect/page-types/site-type', () => {
  it('refuses every seat without the tasks right, and changes nothing', async () => {
    const before = await row();
    expect((await post({ ws, type: 'service' }, anonymous)).status).toBe(401);
    expect((await post({ ws, type: 'service' }, as(stranger))).status).toBe(403);
    expect((await post({ ws, type: 'service' }, as(member))).status).toBe(403);
    expect(await row()).toEqual(before);
  });

  it('refuses a type outside the five', async () => {
    expect((await post({ ws, type: 'blog' }, as(owner))).status).toBe(400);
  });

  it('the owner\'s answer is Confirmed, set by you; a teammate\'s is theirs', async () => {
    const res = await post({ ws, type: 'lead_gen' }, as(owner));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ changed: true, siteType: { type: 'lead_gen', status: 'confirmed', setBy: 'you', setByUser: owner.userId } });
    expect(await row()).toEqual({ status: 'confirmed', type: 'lead_gen', set_by: 'you', set_by_user: owner.userId });
    const again = await post({ ws, type: 'service' }, as(tasker));
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ undo: true });
    expect(await row()).toEqual({ status: 'confirmed', type: 'service', set_by: 'teammate', set_by_user: tasker.userId });
  });
});

describe('POST /connect/page-types/site-type-undo', () => {
  const undo = (headers: Record<string, string>) =>
    fetch(`${base}/connect/page-types/site-type-undo`, { method: 'POST', headers, body: JSON.stringify({ ws }) });

  it('the tasks right only; puts back exactly what the last answer replaced, once', async () => {
    expect((await undo(as(member))).status).toBe(403);
    expect(await row()).toEqual({ status: 'confirmed', type: 'service', set_by: 'teammate', set_by_user: tasker.userId });
    const res = await undo(as(owner));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ restored: true, siteType: { type: 'lead_gen', status: 'confirmed', setBy: 'you' } });
    expect(await row()).toEqual({ status: 'confirmed', type: 'lead_gen', set_by: 'you', set_by_user: owner.userId });
    const none = await undo(as(owner));
    expect(none.status).toBe(409);
  });
});
