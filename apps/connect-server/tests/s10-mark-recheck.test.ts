import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { resetFlagReadersForTesting } from '../../../packages/db/src/runtime-flags.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * CVL-461 S10 at the dashboard's door: "I fixed it" on a crawl to-do, with seo_todo_confirm_from_recheck and
 * seo_recheck_v2 on, re-checks its pages and answers with the verdict; every page clean, the to-do is confirmed. A
 * re-check that fails after the claim saved leaves the claim saved and answers 200 (never "did not save").
 */
const SITE = 'https://t.example';
let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

beforeAll(async () => {
  process.env.SEO_SPIDER_BASE_URL = 'https://spider.example';
  process.env.SEO_SPIDER_CRAWLER_TOKEN = 't';
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('s10', SITE)).workspace_id;
  owner = await seedPrincipal(db, 'owner-s10@example.com');
  await grant(db, ws, owner, 'owner');
  const full = { contract: 'native-1', documents: 5, rows: 5, run: { startUrl: `${SITE}/` },
    issues: [{ issueId: 'missing-title', scope: 'page', pageCount: 2, samples: [`${SITE}/a`, `${SITE}/b`] }] };
  await driver.exec(`insert into seo_audit_runs (workspace_id, task_id, status, cost_usd, provider, source, summary, started_at, finished_at)
                     values ($1, 'run-full', 'done', 0, 'spider', 'app', $2::jsonb, now() - interval '1 hour', now() - interval '1 hour')`, [ws, JSON.stringify(full)]);
  for (const name of ['seo_todo_confirm_from_recheck', 'seo_recheck_v2']) {
    await driver.exec(`insert into runtime_flags (name, enabled) values ($1, true) on conflict (name) do update set enabled = true`, [name]);
  }
  resetFlagReadersForTesting();
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    if (url.startsWith('http://127.0.0.1')) return real(input, init);
    return json({ runId: 'run-full', issueId: 'missing-title', fetched: 2, joined: false, checkedAt: new Date(Date.now() + 1000).toISOString(),
      pages: [{ url: `${SITE}/a`, verdict: 'fixed', status: 200 }, { url: `${SITE}/b`, verdict: 'fixed', status: 200 }],
      counts: { checked: 2, fixed: 2, stillThere: 0, notReached: 0 } });
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

const todo = async (key: string) => (await driver.query<{ id: string }>(
  `insert into todos (workspace_id, problem_key, area, title, status) values ($1, $2, 'seo', $2, 'to_do') returning id`, [ws, key]))[0]!.id;
const mark = (id: string) => fetch(`${base}/connect/todos/mark`, { method: 'POST', headers: as(owner), body: JSON.stringify({ ws, id, mark: 'fix_claimed' }) });
const statusOf = async (id: string) => (await driver.query<{ status: string }>('select status from todos where id = $1', [id]))[0]!.status;

describe('POST /connect/todos/mark — I fixed it on a crawl to-do (CVL-461 S10)', () => {
  it('re-checks now and answers with the verdict; every page clean, the to-do is confirmed fixed', async () => {
    const id = await todo('insight:seo:defect:missing-title');
    const res = await mark(id);
    expect(res.status).toBe(200);
    const body = await res.json() as { after: string; recheck: { outcome: { state: string } } };
    expect(body.after).toBe('fix_claimed');
    expect(body.recheck.outcome.state).toBe('confirmed_fixed');
    expect(await statusOf(id)).toBe('confirmed_fixed');
  });
  it('a re-check that fails after the claim saved: the claim stands and the answer is 200, with no verdict', async () => {
    const id = await todo('insight:seo:defect:missing-title-2');
    // The re-check's own write fails: its table is gone.
    await driver.exec('alter table seo_audit_runs rename to seo_audit_runs_gone');
    try {
      const res = await mark(id);
      expect(res.status).toBe(200);
      expect(await res.json()).not.toHaveProperty('recheck');
      expect(await statusOf(id)).toBe('fix_claimed');
    } finally {
      await driver.exec('alter table seo_audit_runs_gone rename to seo_audit_runs');
    }
  });
});
