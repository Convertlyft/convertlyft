import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * Q51 — SETTINGS → PAGES TO MASK / SKIP IN RECORDINGS, the server half.
 *
 *   GET  /connect/recording-paths   member: the lists, the known pages, may_edit
 *   POST /connect/recording-paths   experiments (the swaps' right): a preview unless confirm: true
 *
 * Validation is the tag's own pattern rules; a write moves only `mask_paths` and `skip_paths`
 * inside `tracker_config`, never the swaps beside them.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
let tester: Principal;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const post = (body: unknown, headers: Record<string, string>) =>
  fetch(`${base}/connect/recording-paths`, { method: 'POST', headers, body: JSON.stringify(body) });
const config = async () =>
  (await driver.query<{ c: Json | null }>('SELECT tracker_config AS c FROM workspaces WHERE id = $1', [ws]))[0]!.c;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('recording paths', 'https://a.example')).workspace_id;
  owner = await seedPrincipal(db, 'rp-owner@example.com');
  member = await seedPrincipal(db, 'rp-member@example.com');
  tester = await seedPrincipal(db, 'rp-tester@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  await grant(db, ws, tester, 'member');
  await driver.exec('update workspace_members set rights = $2 where user_id = $1', [tester.userId, ['experiments']]);
  // Known pages: what visitors reached (the hourly rollup since K4), most visited first.
  for (const [path, views] of [['/account/orders/42', 9], ['/account/settings', 5], ['/admin/users', 3], ['/pricing', 20]] as const) {
    await driver.exec(
      `insert into rollup_hour (workspace_id, grain, hour, k1, n, m) values ($1, 'path', current_date - 1 + interval '12 hours', $2, $3, $3)`,
      [ws, path, views],
    );
  }
  // A swap already baked into the column: a recording-paths write must leave it alone.
  await driver.exec(`update workspaces set tracker_config = '{"swaps":{"v":1,"items":[],"watch":[]}}'::jsonb where id = $1`, [ws]);
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

describe('POST /connect/recording-paths', () => {
  it('refuses a signed-out caller and a seat without the experiments right, and writes nothing', async () => {
    const before = await config();
    const body = { ws, mask_paths: ['/account/*'], confirm: true };
    expect((await post(body, anonymous)).status).toBe(401);
    expect((await post(body, as(member))).status).toBe(403);
    expect(await config()).toEqual(before);
  });

  it('refuses a pattern the tag could never match, with a plain sentence', async () => {
    const res = await post({ ws, skip_paths: ['admin/*'], confirm: true }, as(owner));
    expect(res.status).toBe(400);
    const body = (await res.json()) as Json;
    expect(body).toMatchObject({ error: 'invalid_patterns', field: 'skip_paths' });
    expect(body.message).toContain('must start with /');
    expect((await post({ ws, mask_paths: Array.from({ length: 51 }, (_, i) => `/p${i}`) }, as(owner))).status).toBe(400);
  });

  it('previews by default: the matched known pages, and nothing saved', async () => {
    const before = await config();
    const res = await post({ ws, mask_paths: ['/account/*'], skip_paths: ['/admin/*'] }, as(tester));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.status).toBe('preview');
    expect(body.changed).toBe(true);
    expect(body.matches.mask_paths).toEqual([
      { pattern: '/account/*', count: 2, examples: ['/account/orders/42', '/account/settings'] },
    ]);
    expect(body.matches.skip_paths).toEqual([{ pattern: '/admin/*', count: 1, examples: ['/admin/users'] }]);
    expect(await config()).toEqual(before);
  });

  it('with confirm: true, a seat holding experiments saves only the two keys; [] clears one', async () => {
    const res = await post({ ws, mask_paths: [' /account/* ', '/account/*', ''], skip_paths: ['/admin/*'], confirm: true }, as(tester));
    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).status).toBe('saved');
    expect(await config()).toEqual({
      swaps: { v: 1, items: [], watch: [] },
      mask_paths: ['/account/*'],
      skip_paths: ['/admin/*'],
    });

    // Omitted keeps a list; [] removes its key.
    expect((await post({ ws, skip_paths: [], confirm: true }, as(owner))).status).toBe(200);
    expect(await config()).toEqual({ swaps: { v: 1, items: [], watch: [] }, mask_paths: ['/account/*'] });
  });
});

describe('GET /connect/recording-paths', () => {
  it('a member reads the lists and the known pages, and is told it may not edit', async () => {
    const res = await fetch(`${base}/connect/recording-paths?ws=${ws}`, { headers: as(member) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.mask_paths).toEqual(['/account/*']);
    expect(body.skip_paths).toEqual([]);
    expect(body.known[0]).toBe('/pricing');
    expect(body.may_edit).toBe(false);
    expect(body.tag_src).toMatch(/\/k\/[^/]+\/tracker\.js$/);
    const mine = (await (await fetch(`${base}/connect/recording-paths?ws=${ws}`, { headers: as(tester) })).json()) as Json;
    expect(mine.may_edit).toBe(true);
  });
});

// Owner 2026-10-20 "Record every visit": on by default; turned down from Settings with the same right as the page lists.
describe('/connect/capture', () => {
  const cap = (body: unknown, headers: Record<string, string>) =>
    fetch(`${base}/connect/capture`, { method: 'POST', headers, body: JSON.stringify(body) });
  it('reads every_visit by default, with may_edit for the seat', async () => {
    const res = await fetch(`${base}/connect/capture?ws=${ws}`, { headers: as(member) });
    expect(await res.json()).toEqual({ capture: 'every_visit', may_edit: false });
  });
  it('a member cannot turn it down; a seat with experiments previews, then saves only the capture key', async () => {
    expect((await cap({ ws, capture: 'problems_only', confirm: true }, as(member))).status).toBe(403);
    const before = await config();
    expect(((await (await cap({ ws, capture: 'problems_only' }, as(tester))).json()) as Json).status).toBe('preview');
    expect(await config()).toEqual(before);
    expect(((await (await cap({ ws, capture: 'problems_only', confirm: true }, as(tester))).json()) as Json).status).toBe('saved');
    expect(await config()).toEqual({ ...before, capture: 'problems' });
    await cap({ ws, capture: 'every_visit', confirm: true }, as(owner));
    expect(await config()).toEqual(before);
  });
});
