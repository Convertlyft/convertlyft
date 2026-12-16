import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';
import { insertEvent } from '../../../packages/db/src/events-store.ts';
import { findOrCreateVisitor } from '../../../packages/db/src/visitors.ts';

/**
 * G3 (SPEED-SCALE-BUILD) — an owner creates, previews and launches a test
 * through /connect/swaps, without typing a selector. A draft reaches no
 * visitor; its arms are managed with the test, never one by one.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
let experimenter: Principal;

const post = (body: unknown, who: Principal) =>
  fetch(`${base}/connect/swaps`, { method: 'POST', headers: as(who), body: JSON.stringify({ ws, ...(body as object) }) });

const TEST = {
  action: 'test_create',
  name: 'Headline test',
  page_kind: 'exact',
  page_value: '/',
  element_selector: 'h1',
  original: 'Fix what stops people buying',
  goal_event_key: 'signup',
  split: [50, 50],
  variants: ['See what stops people buying'],
};

const baked = async () =>
  ((await driver.query<{ tracker_config: { swaps?: { items: unknown[] } } | null }>(
    'select tracker_config from workspaces where id = $1',
    [ws],
  ))[0]?.tracker_config?.swaps?.items ?? []).length;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('tests', 'https://a.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  experimenter = await seedPrincipal(db, 'experimenter@example.com');
  await grant(db, ws, experimenter, 'member');
  await driver.exec('UPDATE workspace_members SET rights = $2 WHERE user_id = $1', [experimenter.userId, ['experiments']]);
  server = createConnectServer({
    env: { ...AUTHZ_ENV, CVL_SWAP_PREVIEW_SECRET: 'preview-secret' },
    store: driver,
    fetchImpl: (async (url: string) =>
      new Response('<html><body><h1 class="hero">Fix what stops people buying</h1><a href="/signup">Start</a></body></html>', {
        headers: { 'content-type': 'text/html' },
      })) as unknown as typeof fetch,
    installLookup: async () => ['93.184.216.34'],
  } as Parameters<typeof createConnectServer>[0]);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

describe('creating, previewing and launching a test', () => {
  it('the setup read offers the page\'s parts with no selector typed', async () => {
    const res = await fetch(`${base}/connect/swaps/test-setup?ws=${ws}&path=/`, { headers: as(owner) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { elements: Array<{ selector: string; text: string }>; page_url: string };
    expect(body.page_url).toBe('https://a.example/');
    expect(body.elements).toEqual([
      { selector: 'h1', kind: 'Main headline', text: 'Fix what stops people buying' },
      { selector: 'a[href="/signup"]', kind: 'Link', text: 'Start' },
    ]);
  });

  it('the setup read offers the goals this site recorded in the last 28 days, from the hourly rollup (K4)', async () => {
    const at = (daysAgo: number) => `now() - interval '${daysAgo} days'`;
    for (const [key, n, ago] of [['signup', 7, 2], ['signup', 3, 10], ['purchase', 4, 1], ['pageview', 90, 1], ['purchase', 50, 40]] as const) {
      await driver.query(
        `insert into rollup_hour (workspace_id, grain, hour, k1, n, m) values ($1, 'key', date_trunc('hour', ${at(ago)}), $2, $3, $3)
         on conflict do nothing`, [ws, key, n]);
    }
    const res = await fetch(`${base}/connect/swaps/test-setup?ws=${ws}&path=/`, { headers: as(owner) });
    const body = (await res.json()) as { goals: Array<{ event_key: string; times: number }> };
    // signup 7 + 3; purchase 4 (its 50 are 40 days back); a pageview is never a goal.
    expect(body.goals).toEqual([{ event_key: 'signup', times: 10 }, { event_key: 'purchase', times: 4 }]);
  });

  it('a member without test rights cannot create one', async () => {
    expect((await post(TEST, member)).status).toBe(403);
  });

  it('create makes a draft that reaches no visitor; a variant previews; launch bakes both arms', async () => {
    const res = await post(TEST, owner);
    expect(res.status).toBe(200);
    const made = (await res.json()) as { test_id: string; arms: Array<{ arm: string; swap_id: string }>; tests: Array<{ id: string; status: string }>; swaps: unknown[] };
    expect(made.arms.map((a) => a.arm)).toEqual(['control', 'v1']);
    expect(made.tests.find((t) => t.id === made.test_id)?.status).toBe('draft');
    expect(made.swaps).toEqual([]);
    expect(await baked()).toBe(0);

    const variant = made.arms[1]!.swap_id;
    const preview = await post({ action: 'preview', id: variant }, owner);
    expect(preview.status).toBe(200);
    // An arm is not switched on by itself.
    expect((await post({ action: 'enable', id: variant }, owner)).status).toBe(409);

    const launch = await post({ action: 'test_launch', id: made.test_id }, owner);
    expect(launch.status).toBe(200);
    expect(await baked()).toBe(2);
    expect((await post({ action: 'test_launch', id: made.test_id }, owner)).status).toBe(409);
    // Once running, no preview — it is live.
    expect((await post({ action: 'preview', id: variant }, owner)).status).toBe(409);
  });

  // G5: an owner's test is judged by the results engine — a verdict per version.
  it('a launched test reads back a verdict per version, from the counted exposures', async () => {
    const made = (await (await post({ ...TEST, name: 'Judged', min_effect: 0.2 }, owner)).json()) as { test_id: string };
    expect((await post({ action: 'test_launch', id: made.test_id }, owner)).status).toBe(200);
    for (const [anon, arm] of [['a1', 'control'], ['a2', 'v1']] as const) {
      const visitor = await findOrCreateVisitor(driver as never, ws, anon);
      await insertEvent(driver as never, {
        workspaceId: ws, funnelId: null, eventId: crypto.randomUUID(), visitorRowId: visitor, eventKey: 'experiment_exposure',
        stageId: null, occurredAt: new Date().toISOString(), receivedAt: new Date().toISOString(),
        properties: { experiment_id: made.test_id, arm, control: arm === 'control', path: '/' }, isInternal: false,
      });
    }
    const res = await fetch(`${base}/connect/swaps/experiments?ws=${ws}`, { headers: as(owner) });
    const body = (await res.json()) as { experiments: Array<{ id: string; verdicts?: Array<{ verdict: string; people: number }>; arms: Array<{ exposed: number }> }> };
    const mine = body.experiments.find((e) => e.id === made.test_id)!;
    expect(mine.arms.map((a) => a.exposed)).toEqual([1, 1]);
    expect(mine.verdicts?.map((v) => [v.verdict, v.people])).toEqual([['keep_running', 2]]);
  });

  // G6: instant Pause — the test stops and every arm leaves the tag at once.
  it('Pause stops a running test and takes every arm out of the tag', async () => {
    const made = (await (await post({ ...TEST, name: 'Pause me' }, owner)).json()) as { test_id: string };
    await post({ action: 'test_launch', id: made.test_id }, owner);
    const before = await baked();
    const res = await post({ action: 'test_stop', id: made.test_id }, owner);
    expect(res.status).toBe(200);
    expect(await baked()).toBe(before - 2);
    expect((await post({ action: 'test_stop', id: made.test_id }, owner)).status).toBe(409);
  });

  // G8: proposing wording saves nothing; with no model key it says so.
  it('propose suggests nothing and saves nothing when no model is configured', async () => {
    const before = (await driver.query<{ n: number }>('select count(*)::int as n from swaps where workspace_id = $1', [ws]))[0]!.n;
    const res = await post({ action: 'propose', element_selector: 'h1', original: 'Fix what stops people buying', description: 'warmer', page_value: '/' }, owner);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { reason: string }).reason).toMatch(/No model key/);
    const after = (await driver.query<{ n: number }>('select count(*)::int as n from swaps where workspace_id = $1', [ws]))[0]!.n;
    expect(after).toBe(before);
  });

  // Proposing calls a paid model, so the seat needs the right that spends, as the Ask door does.
  it('propose is refused to a seat with test rights but not ai_spend, before any model is asked', async () => {
    const res = await post({ action: 'propose', element_selector: 'h1', original: 'Fix what stops people buying', description: 'warmer', page_value: '/' }, experimenter);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe('the ai_spend right is required');
  });

  it('THE CONTROL — the same seat may still create a test', async () => {
    expect((await post({ ...TEST, name: 'Experimenter test' }, experimenter)).status).toBe(200);
  });

  it('a version that changes a price is refused with the swap rules\' own sentence', async () => {
    const res = await post({ ...TEST, variants: ['Now only $9.99'] }, owner);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('refused');
  });
});
