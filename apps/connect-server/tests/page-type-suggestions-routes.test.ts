import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { upsertReadings, type Reading } from '../../../packages/db/src/page-types/store.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PT10 — SUGGESTED FOLDER RULES, OVER HTTP.
 *
 *   GET  /connect/page-types/suggestions        ?ws                    the room's suggestions (any member reads;
 *                                                                       a seat without Tasks sees them, no buttons)
 *   POST /connect/page-types/suggestion-dismiss {ws, kind, pattern, type}   hide one for good (Tasks)
 *
 * Two segments under /connect, as every connect path is (staging routes exactly two). Apply is PT9's
 * POST /connect/page-types/rules, Undo its /undo.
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

const est = (pathKey: string): Reading => ({
  pathKey, url: `https://a.example${pathKey}`, status: 'estimated', type: 'category_listing', candidates: null, facts: {},
  notSortedReason: null, platformCertain: false, basis: 'rule', rulesType: 'category_listing', askedType: null, fingerprint: 'f', runId: 'run-1',
});
const KEYS = ['/collections/rings', '/collections/necklaces', '/collections/earrings'];
const list = (w: string) => `/connect/page-types/suggestions?ws=${w}`;
const DISMISS = '/connect/page-types/suggestion-dismiss';
const dismissals = async (w: string) =>
  (await driver.query<{ n: number }>(`select count(*)::int n from page_type_rule_dismissals where workspace_id = $1`, [w]))[0]!.n;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('suggested rules', 'https://a.example')).workspace_id;
  wsB = (await db.createWorkspace('somebody else', 'https://b.example')).workspace_id;
  owner = await seedPrincipal(db, 'pts-owner@example.com');
  member = await seedPrincipal(db, 'pts-member@example.com');
  tasker = await seedPrincipal(db, 'pts-tasker@example.com');
  stranger = await seedPrincipal(db, 'pts-stranger@example.com');
  ownerB = await seedPrincipal(db, 'pts-owner-b@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  await grant(db, ws, tasker, 'member');
  await grant(db, wsB, ownerB, 'owner');
  await driver.exec(`update workspace_members set rights = $2 where user_id = $1`, [tasker.userId, ['tasks']]);
  await upsertReadings(driver as never, ws, KEYS.map(est));
  await upsertReadings(driver as never, wsB, KEYS.map(est));
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

describe('GET /connect/page-types/suggestions', () => {
  it('any member of the site reads them; nobody else', async () => {
    expect((await send('GET', list(ws), undefined, anonymous)).status).toBe(401);
    for (const who of [stranger, ownerB]) expect((await send('GET', list(ws), undefined, as(who))).status, who.email).toBe(403);
    for (const who of [owner, member, tasker]) {
      const res = await send('GET', list(ws), undefined, as(who));
      expect(res.status, who.email).toBe(200);
      const body = (await res.json()) as Json;
      expect(body.suggestions).toMatchObject([{ kind: 'under', pattern: '/collections/', type: 'category_listing', pages: 3, wouldChange: 3 }]);
      // The share comes with its denominator and window, counted as the room counts.
      expect(body.suggestions[0].visits).toMatchObject({ matched: 0, total: expect.any(Number), window: { days: 30 } });
      expect(JSON.stringify(body)).not.toMatch(/basis|platform_certain|rules_type|asked_type|rule_id/);
    }
  });
});

describe('the read is kept 15 seconds, like /page-types', () => {
  it('a change behind the room’s back waits for the cache; a write through the room clears it', async () => {
    const ws3 = (await db.createWorkspace('cached', 'https://c.example')).workspace_id;
    await grant(db, ws3, owner, 'owner');
    await upsertReadings(driver as never, ws3, KEYS.map(est));
    const read = async () => ((await (await send('GET', list(ws3), undefined, as(owner))).json()) as Json).suggestions;
    expect(await read()).toHaveLength(1);
    await driver.exec(`insert into page_type_rule_dismissals (workspace_id, kind, pattern, type) values ($1, 'under', '/collections/', 'category_listing')`, [ws3]);
    expect(await read()).toHaveLength(1);
    await driver.exec(`delete from page_type_rule_dismissals where workspace_id = $1`, [ws3]);
    expect((await send('POST', DISMISS, { ws: ws3, kind: 'under', pattern: '/collections/', type: 'category_listing' }, as(owner))).status).toBe(200);
    expect(await read()).toEqual([]);
  });
});

describe('POST /connect/page-types/suggestion-dismiss', () => {
  const body = (w: string) => ({ ws: w, kind: 'under', pattern: '/collections/', type: 'category_listing' });

  it('the Tasks right only, and nothing is recorded for a refusal', async () => {
    expect((await send('POST', DISMISS, body(ws), anonymous)).status).toBe(401);
    for (const who of [stranger, ownerB, member]) expect((await send('POST', DISMISS, body(ws), as(who))).status, who.email).toBe(403);
    expect(await dismissals(ws)).toBe(0);
  });

  it('400 for a bad kind, folder or type', async () => {
    for (const bad of [{ kind: 'near' }, { pattern: '/' }, { pattern: '' }, { type: 'landing' }]) { // guard: CVL-388 R-S5-08 — search is a type now
      expect((await send('POST', DISMISS, { ...body(ws), ...bad }, as(owner))).status, JSON.stringify(bad)).toBe(400);
    }
    expect(await dismissals(ws)).toBe(0);
  });

  it('hides it for this site only; a second press is no error', async () => {
    const res = await send('POST', DISMISS, body(ws), as(tasker));
    expect(res.status).toBe(200);
    expect((await send('POST', DISMISS, body(ws), as(owner))).status).toBe(200);
    expect(await dismissals(ws)).toBe(1);
    expect(((await (await send('GET', list(ws), undefined, as(owner))).json()) as Json).suggestions).toEqual([]);
    expect(((await (await send('GET', list(wsB), undefined, as(ownerB))).json()) as Json).suggestions).toHaveLength(1);
    expect(await dismissals(wsB)).toBe(0);
  });

  it('a folder written another way is the same folder', async () => {
    expect((await send('POST', DISMISS, { ...body(wsB), pattern: '/Collections' }, as(ownerB))).status).toBe(200);
    const [row] = await driver.query<{ pattern: string }>(`select pattern from page_type_rule_dismissals where workspace_id = $1`, [wsB]);
    expect(row!.pattern).toBe('/collections/');
  });
});
