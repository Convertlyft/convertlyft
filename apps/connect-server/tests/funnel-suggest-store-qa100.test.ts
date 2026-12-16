import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { JWT_SECRET, grant, seedPrincipal } from './authz-fixtures.ts';
import { FUNNEL_WORDS } from '../../../packages/db/src/owner-words';
import { SUGGEST_LIVE_MAX_PAGEVIEWS, workOutSuggestions } from '../../../packages/db/src/funnel-suggest-store';

/**
 * CVL-388 QA-100 on the route the Funnels page calls (GET /connect/funnels/suggest): a site over the live size
 * (page views in the window, from the rollups) is answered from the suggestions the night job worked out, with
 * when; before the first night it says they are worked out overnight. A small site is still worked out live.
 * The route only reads.
 */

const ENV = { PREVIEW_BASE_URL: 'http://localhost:3000', SUPABASE_JWT_SECRET: JWT_SECRET };
let db: ConvertlyftDb;
let driver: PgDriver;
let server: Server;
let base: string;
let small: string;
let big: string;
const headers: Record<string, string> = {};
type Json = Record<string, any>;

const suggest = async (ws: string) => {
  const res = await fetch(`${base}/connect/funnels/suggest?ws=${ws}`, { headers });
  return { status: res.status, body: (await res.json()) as Json };
};
const stored = async (ws: string) =>
  (await driver.query<{ n: number }>('select count(*)::int n from funnel_suggestions where workspace_id = $1', [ws]))[0]!.n;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = (db as unknown as { driver: PgDriver }).driver;
  small = (await db.createWorkspace('qa100 small')).workspace_id;
  big = (await db.createWorkspace('qa100 big')).workspace_id;
  const owner = await seedPrincipal(db, 'qa100-owner@example.com');
  await grant(db, small, owner, 'owner');
  await grant(db, big, owner, 'owner');
  headers.cookie = owner.cookie;
  // [removed when published: a note that named a real site or a private business detail]
  await driver.query(
    `insert into rollup_daily_events (workspace_id, day, event_key, events, visitors, sessions) values ($1, current_date - 1, 'pageview', $2, 1, 1)`,
    [big, SUGGEST_LIVE_MAX_PAGEVIEWS + 1],
  );
  server = createConnectServer({ env: ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('GET /connect/funnels/suggest — QA-100', () => {
  it('a small site is worked out live, and nothing is stored', async () => {
    const { status, body } = await suggest(small);
    expect(status).toBe(200);
    expect(body.status).not.toBe('pending');
    expect(body.workedOutAt).toBeUndefined();
    expect(await stored(small)).toBe(0);
  });

  it('a big site before its first night says the suggestions are worked out overnight (and writes nothing)', async () => {
    const { status, body } = await suggest(big);
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: 'pending', reason: FUNNEL_WORDS.suggestPending });
    expect(await stored(big)).toBe(0);
  });

  it('after the night job worked them out, a big site gets them with when', async () => {
    const result = await workOutSuggestions(driver as never, big, 60_000);
    const { body } = await suggest(big);
    expect(body.status).toBe(result.status);
    expect(Date.parse(body.workedOutAt)).toBeGreaterThan(0);
    expect(await stored(big)).toBe(1);
  });
});
