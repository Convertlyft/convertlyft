import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { upsertReadings, type Reading } from '../../../packages/db/src/page-types/store.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PT9 — YOUR PAGE TYPE RULES, OVER HTTP.
 *
 *   POST /connect/page-types/set        now also answers `suggest` ("Are all pages under /services/ …?")
 *   GET  /connect/page-types/preview    ?ws&kind&pattern&type   what a rule would do ("Show me")
 *   GET  /connect/page-types/rules      ?ws                     Settings → Page type rules (any member reads)
 *   POST /connect/page-types/rules      {ws,kind,pattern,type,include_future,example}   apply; Undo = /undo
 *   DELETE /connect/page-types/rules    ?ws&id                  remove; Undo = /undo
 *
 * Every write, and the preview, is the `tasks` right: anonymous 401; a stranger, another site's
 * owner and a member without it 403, with nothing moved. A rule id of another workspace is 404.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let wsB: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
let tasker: Principal;
let stranger: Principal;
let ownerB: Principal;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const send = (method: string, path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });

const est = (pathKey: string, type: Reading['type'] = 'contact'): Reading => ({
  pathKey, url: `https://a.example${pathKey}`, status: 'estimated', type, candidates: null, facts: {},
  notSortedReason: null, platformCertain: false, basis: 'rule', rulesType: type, askedType: null, fingerprint: 'f', runId: 'run-1',
});

async function held(key: string) {
  const [r] = await driver.query<Record<string, unknown>>(
    `select status, type, set_by from page_types where workspace_id = $1 and path_key = $2`, [ws, key]);
  return r;
}
const liveRules = async (w: string) =>
  (await driver.query<{ n: number }>(`select count(*)::int n from page_type_rules where workspace_id = $1 and removed_at is null`, [w]))[0]!.n;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('page type rules', 'https://a.example')).workspace_id;
  wsB = (await db.createWorkspace('somebody else', 'https://b.example')).workspace_id;
  owner = await seedPrincipal(db, 'ptr-owner@example.com');
  member = await seedPrincipal(db, 'ptr-member@example.com');
  tasker = await seedPrincipal(db, 'ptr-tasker@example.com');
  stranger = await seedPrincipal(db, 'ptr-stranger@example.com');
  ownerB = await seedPrincipal(db, 'ptr-owner-b@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  await grant(db, ws, tasker, 'member');
  await grant(db, wsB, ownerB, 'owner');
  await driver.exec(`update workspace_members set rights = $2 where user_id = $1`, [tasker.userId, ['tasks']]);
  await upsertReadings(driver as never, ws, ['/services/a', '/services/b', '/services/c', '/services/d'].map((k) => est(k)));
  await upsertReadings(driver as never, wsB, ['/services/a', '/services/b', '/services/c'].map((k) => est(k)));
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

describe('the question after a change', () => {
  it('/set answers `suggest` for a folder two other pages share', async () => {
    const res = await send('POST', '/connect/page-types/set', { ws, paths: ['/services/a'], type: 'service' }, as(owner));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.suggest).toMatchObject({ kind: 'under', pattern: '/services/', type: 'service', example: '/services/a', wouldChange: 3 });
    // Nothing internal: no rule ids, no method.
    expect(JSON.stringify(body)).not.toMatch(/basis|platform_certain|rules_type|asked_type/);
  });
});

describe('GET /connect/page-types/preview', () => {
  const q = (w: string) => `/connect/page-types/preview?ws=${w}&kind=under&pattern=${encodeURIComponent('/services/')}&type=service`;

  it('tasks only; 400 for a bad kind, pattern or type', async () => {
    expect((await send('GET', q(ws), undefined, anonymous)).status).toBe(401);
    for (const who of [stranger, ownerB, member]) expect((await send('GET', q(ws), undefined, as(who))).status, who.email).toBe(403);
    expect((await send('GET', q(ws).replace('kind=under', 'kind=near'), undefined, as(owner))).status).toBe(400);
    // guard: CVL-388 R-S5-08 — search is a type now; a word outside the list is still refused.
    expect((await send('GET', q(ws).replace('type=service', 'type=landing'), undefined, as(owner))).status).toBe(400);
    expect((await send('GET', `/connect/page-types/preview?ws=${ws}&kind=under&pattern=%2F%3Fx%3D1&type=service`, undefined, as(owner))).status).toBe(400);
  });

  it('counts this workspace’s pages only', async () => {
    const res = await send('GET', q(ws), undefined, as(tasker));
    expect(res.status).toBe(200);
    const p = (await res.json()) as Json;
    expect(p).toMatchObject({ matches: 4, keptConfirmed: 1 });
    expect(p.examples.length).toBe(4);
    expect(p.visits).toMatchObject({ total: expect.any(Number), window: { days: 30 } });
  });
});

describe('POST/DELETE /connect/page-types/rules', () => {
  it('refuses every seat without tasks, and nothing moves', async () => {
    const body = { ws, kind: 'under', pattern: '/services/', type: 'service', include_future: true };
    expect((await send('POST', '/connect/page-types/rules', body, anonymous)).status).toBe(401);
    for (const who of [stranger, ownerB, member]) expect((await send('POST', '/connect/page-types/rules', body, as(who))).status, who.email).toBe(403);
    expect(await liveRules(ws)).toBe(0);
    expect(await held('/services/b')).toMatchObject({ status: 'estimated', set_by: 'system' });
  });

  it('apply → list → remove → undo, each in its own words; another workspace sees none of it', async () => {
    const res = await send('POST', '/connect/page-types/rules', { ws, kind: 'under', pattern: '/services/', type: 'service', include_future: true, example: '/services/a' }, as(tasker));
    expect(res.status).toBe(200);
    const applied = (await res.json()) as Json;
    expect(applied.batch_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(applied.changed).toEqual(['/services/b', '/services/c', '/services/d']);
    expect(await held('/services/b')).toEqual({ status: 'confirmed', type: 'service', set_by: 'your_rule' });

    // Any member reads the list; it never carries a token id.
    const list = (await (await send('GET', `/connect/page-types/rules?ws=${ws}`, undefined, as(member))).json()) as Json;
    expect(list.rules).toHaveLength(1);
    expect(list.rules[0]).toMatchObject({ kind: 'under', pattern: '/services/', example: '/services/a', type: 'service', includeFuture: true, pages: 3, createdBy: 'teammate', createdByUser: tasker.userId });
    expect(Object.keys(list.rules[0])).not.toContain('createdByToken');
    expect(((await (await send('GET', `/connect/page-types/rules?ws=${wsB}`, undefined, as(ownerB))).json()) as Json).rules).toEqual([]);
    expect((await send('GET', `/connect/page-types/rules?ws=${ws}`, undefined, as(stranger))).status).toBe(403);

    const id = list.rules[0].id;
    expect((await send('DELETE', `/connect/page-types/rules?ws=${ws}&id=${id}`, undefined, as(member))).status).toBe(403);
    expect((await send('DELETE', `/connect/page-types/rules?ws=${wsB}&id=${id}`, undefined, as(ownerB))).status).toBe(404);
    const del = await send('DELETE', `/connect/page-types/rules?ws=${ws}&id=${id}`, undefined, as(owner));
    expect(del.status).toBe(200);
    const removed = (await del.json()) as Json;
    expect(removed.reverted).toEqual(['/services/b', '/services/c', '/services/d']);
    expect(await held('/services/b')).toEqual({ status: 'estimated', type: 'contact', set_by: 'system' });
    expect((await send('DELETE', `/connect/page-types/rules?ws=${ws}&id=${id}`, undefined, as(owner))).status).toBe(404);

    const undo = await send('POST', '/connect/page-types/undo', { ws, batch_id: removed.batch_id }, as(owner));
    expect(undo.status).toBe(200);
    expect(await held('/services/b')).toEqual({ status: 'confirmed', type: 'service', set_by: 'your_rule' });
    expect(await liveRules(ws)).toBe(1);
  });

  it('/undo of an old batch leaves no page under a rule that is not live; a funnel that uses one hears of it', async () => {
    const wsU = (await db.createWorkspace('undo orphans', 'https://u.example')).workspace_id;
    await grant(db, wsU, owner, 'owner');
    await upsertReadings(driver as never, wsU, ['/team/a', '/team/b', '/team/c'].map((k) => est(k)));
    const [f] = await driver.query<{ id: string }>(`insert into funnels (workspace_id, name, kind, source) values ($1, 'Hire', 'steps', 'owner') returning id::text`, [wsU]);
    await driver.exec(`insert into funnel_steps (funnel_id, position, event_key, path_contains) values ($1, 1, 'pageview', '/team/')`, [f!.id]);
    const apply = async () => (await (await send('POST', '/connect/page-types/rules', { ws: wsU, kind: 'under', pattern: '/Team/', type: 'about', include_future: true }, as(owner))).json()) as Json;
    await apply();
    const b = await apply();
    await apply();
    const notices = async () => (await driver.query<{ n: number }>(`select count(*)::int n from notifications where workspace_id = $1 and kind = 'funnel'`, [wsU]))[0]!.n;
    expect(await notices()).toBe(1); // the first apply re-typed the pages; the next two kept the type
    const undo = await send('POST', '/connect/page-types/undo', { ws: wsU, batch_id: b.batch_id }, as(owner));
    expect(undo.status).toBe(200);
    expect(((await undo.json()) as Json).orphaned).toEqual(['/team/a', '/team/b', '/team/c']);
    const [row] = await driver.query<Record<string, unknown>>(`select status, type, set_by from page_types where workspace_id = $1 and path_key = '/team/a'`, [wsU]);
    expect(row).toEqual({ status: 'estimated', type: 'contact', set_by: 'system' });
    expect(await notices()).toBe(2); // the undo re-typed them back: the funnel hears again
  });

  it('400 for a folder that is not one, a kind or type outside the list', async () => {
    const post = (b: Record<string, unknown>) => send('POST', '/connect/page-types/rules', { ws, include_future: true, ...b }, as(owner));
    // A folder is normalised as the store keys pages (/Services → /services/); the whole site is never one.
    expect((await post({ kind: 'under', pattern: '/?x=1', type: 'service' })).status).toBe(400);
    expect((await post({ kind: 'under', pattern: '#/x', type: 'service' })).status).toBe(400);
    expect((await post({ kind: 'under', pattern: '/', type: 'service' })).status).toBe(400);
    expect((await post({ kind: 'near', pattern: '/services/', type: 'service' })).status).toBe(400);
    // guard: CVL-388 R-S5-08 — search is a type now; a word outside the list is still refused.
    expect((await post({ kind: 'under', pattern: '/services/', type: 'landing' })).status).toBe(400);
    expect((await post({ kind: 'like', pattern: '', type: 'service' })).status).toBe(400);
  });
});
