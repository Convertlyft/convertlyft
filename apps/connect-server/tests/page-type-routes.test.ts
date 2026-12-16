import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { upsertReadings, type Reading } from '../../../packages/db/src/page-types/store.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PT8 — THE PAGE TYPES ROOM'S TWO WRITES.
 *
 *   POST /connect/page-types/set  {ws, paths (1–100), type}  → Confirmed, set by you or a teammate
 *   POST /connect/page-types/undo {ws, batch_id}             → the batch's pages exactly as they were
 *
 * Both are the `tasks` right (the Errors room's "whose code" answers take the same one, ARCHITECTURE
 * R13): anonymous 401, a stranger 403, another site's owner 403, a member without `tasks` 403 — each
 * with a witness read proving nothing moved — and a member holding `tasks`, or the owner, 200.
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
let ownerB: Principal;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

const needsYou = (pathKey: string): Reading => ({
  pathKey, url: `https://a.example${pathKey}`, status: 'needs_you', type: null, candidates: ['contact', 'service'],
  facts: { contact: ['whatsapp_in_page'], service: ['address_under:/services/'] }, notSortedReason: null,
  platformCertain: false, basis: 'rule', rulesType: 'service', askedType: 'contact', fingerprint: 'f', runId: 'run-1',
});

async function witness(key: string) {
  const [r] = await driver.query<Record<string, unknown>>(
    `select status, type, set_by, set_by_user::text from page_types where workspace_id = $1 and path_key = $2`, [ws, key]);
  const [c] = await driver.query<{ n: number }>(`select count(*)::int n from page_type_changes where workspace_id = $1 and path_key = $2`, [ws, key]);
  return { ...r, changes: c!.n };
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('page types', 'https://a.example')).workspace_id;
  const wsB = (await db.createWorkspace('somebody else', 'https://b.example')).workspace_id;
  owner = await seedPrincipal(db, 'pt-owner@example.com');
  member = await seedPrincipal(db, 'pt-member@example.com');
  tasker = await seedPrincipal(db, 'pt-tasker@example.com');
  stranger = await seedPrincipal(db, 'pt-stranger@example.com');
  ownerB = await seedPrincipal(db, 'pt-owner-b@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  await grant(db, ws, tasker, 'member');
  await grant(db, wsB, ownerB, 'owner');
  await driver.exec(`update workspace_members set rights = $2 where user_id = $1`, [tasker.userId, ['tasks']]);
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

describe('POST /connect/page-types/set', () => {
  it('refuses every seat without the tasks right, and changes nothing', async () => {
    await upsertReadings(driver as never, ws, [needsYou('/refused')]);
    const before = await witness('/refused');
    const body = { ws, paths: ['/refused'], type: 'service' };
    expect((await post('/connect/page-types/set', body, anonymous)).status).toBe(401);
    for (const who of [stranger, ownerB, member]) {
      expect((await post('/connect/page-types/set', body, as(who))).status, who.email).toBe(403);
    }
    expect(await witness('/refused')).toEqual(before);
  });

  it('a member holding tasks sets it: Confirmed, set by a teammate, and a batch id to undo it', async () => {
    await upsertReadings(driver as never, ws, [needsYou('/tasker')]);
    const res = await post('/connect/page-types/set', { ws, paths: ['/tasker'], type: 'service' }, as(tasker));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body).toMatchObject({ changed: ['/tasker'], missing: [] });
    expect(body.batch_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await witness('/tasker')).toEqual({ status: 'confirmed', type: 'service', set_by: 'teammate', set_by_user: tasker.userId, changes: 1 });
  });

  it('the owner sets it: set by you', async () => {
    await upsertReadings(driver as never, ws, [needsYou('/owner')]);
    const res = await post('/connect/page-types/set', { ws, paths: ['/owner'], type: 'contact' }, as(owner));
    expect(res.status).toBe(200);
    expect(await witness('/owner')).toMatchObject({ status: 'confirmed', type: 'contact', set_by: 'you', set_by_user: owner.userId });
  });

  it('400 for no paths, more than 100, a path that is not text, or a type outside the 17', async () => {
    const send = (b: Record<string, unknown>) => post('/connect/page-types/set', { ws, ...b }, as(owner));
    expect((await send({ paths: [], type: 'service' })).status).toBe(400);
    expect((await send({ paths: Array.from({ length: 101 }, (_, i) => `/p${i}`), type: 'service' })).status).toBe(400);
    expect((await send({ paths: [42], type: 'service' })).status).toBe(400);
    expect((await send({ paths: ['/x'.repeat(600)], type: 'service' })).status).toBe(400);
    // guard: CVL-388 R-S5-08 — search is a type now; a word outside the list is still refused.
    expect((await send({ paths: ['/a'], type: 'landing' })).status).toBe(400);
    expect((await send({ paths: ['/a'] })).status).toBe(400);
    // Exactly 100 is allowed (the pages it does not hold come back as missing).
    const hundred = await send({ paths: Array.from({ length: 100 }, (_, i) => `/none-${i}`), type: 'service' });
    expect(hundred.status).toBe(200);
    expect(((await hundred.json()) as Json).missing).toHaveLength(100);
  });
});

describe('POST /connect/page-types/undo', () => {
  it('puts the page back exactly as it was; a second undo is 409; an unknown batch 404', async () => {
    await upsertReadings(driver as never, ws, [needsYou('/undo')]);
    const before = await driver.query(`select row_to_json(t)::text r from page_types t where workspace_id = $1 and path_key = '/undo'`, [ws]);
    const set = (await (await post('/connect/page-types/set', { ws, paths: ['/undo'], type: 'booking' }, as(owner))).json()) as Json;
    const undo = await post('/connect/page-types/undo', { ws, batch_id: set.batch_id }, as(owner));
    expect(undo.status).toBe(200);
    expect(await undo.json()).toMatchObject({ restored: ['/undo'], skipped: [] });
    const after = await driver.query(`select row_to_json(t)::text r from page_types t where workspace_id = $1 and path_key = '/undo'`, [ws]);
    expect(after).toEqual(before);
    expect((await post('/connect/page-types/undo', { ws, batch_id: set.batch_id }, as(owner))).status).toBe(409);
    expect((await post('/connect/page-types/undo', { ws, batch_id: '33333333-3333-4333-8333-333333333333' }, as(owner))).status).toBe(404);
    expect((await post('/connect/page-types/undo', { ws, batch_id: 'nope' }, as(owner))).status).toBe(400);
  });

  it('refuses a seat without tasks before it looks at the batch', async () => {
    await upsertReadings(driver as never, ws, [needsYou('/undo-refused')]);
    const set = (await (await post('/connect/page-types/set', { ws, paths: ['/undo-refused'], type: 'about' }, as(owner))).json()) as Json;
    const before = await witness('/undo-refused');
    expect((await post('/connect/page-types/undo', { ws, batch_id: set.batch_id }, anonymous)).status).toBe(401);
    for (const who of [stranger, ownerB, member]) {
      expect((await post('/connect/page-types/undo', { ws, batch_id: set.batch_id }, as(who))).status, who.email).toBe(403);
    }
    expect(await witness('/undo-refused')).toEqual(before);
  });

  it('an unowned path under the prefix falls through to whoever owns it', async () => {
    expect((await post('/connect/page-types/nothing-here', { ws }, as(owner))).status).toBe(404);
  });
});
