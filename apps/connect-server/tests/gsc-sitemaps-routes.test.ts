import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import { bindConnection, setConnectionAsset, type PgDriver } from '../lib/connections-store.ts';
import { resetConnectDebounceForTesting } from '../lib/connect-channels.ts';
import { resetPipedreamTokenCacheForTesting } from '../lib/pipedream.ts';
import { as, grant, JWT_SECRET, seedPrincipal, type Principal } from './authz-fixtures.ts';

// The Indexing tab's two routes end to end (owner decisions Q48/Q49):
//   GET  /connect/google_search_console/sitemaps         — list (or ?path= one) + the stored facts
//   POST /connect/google_search_console/sitemaps/submit  — preview by default; confirm:true submits
// pglite carries the real schema (0316 included); a fake fetch plays the
// broker's account read AND Google behind the proxy.

const ENV = {
  PREVIEW_BASE_URL: 'http://localhost:3000',
  PIPEDREAM_CLIENT_ID: 'pd-route-test',
  PIPEDREAM_CLIENT_SECRET: 'pd-secret-test',
  PIPEDREAM_PROJECT_ID: 'proj-route',
  SUPABASE_JWT_SECRET: JWT_SECRET,
};

const SITE = 'sc-domain:site.example';
const FEED = 'https://site.example/sitemap.xml';
const WRITE = 'https://www.googleapis.com/auth/webmasters';
const READONLY = 'https://www.googleapis.com/auth/webmasters.readonly';

const READ_ENTRY = {
  path: FEED,
  lastSubmitted: '2026-04-26T15:45:25.374Z',
  isPending: false,
  isSitemapsIndex: false,
  type: 'sitemap',
  lastDownloaded: '2026-10-08T10:41:44.180Z',
  warnings: '1',
  errors: '0',
  contents: [{ type: 'web', submitted: '21', indexed: '0' }],
};

interface FakeOpts {
  scopes?: string[] | 'fail';
  list?: 'ok' | 'fail';
  put?: { status: number; body?: unknown };
  /** The entry Google answers for a get after the submit. */
  afterSubmit?: Record<string, unknown>;
}

function fakeVendors(opts: FakeOpts = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? 'GET';
    const answer = (status: number, body: unknown) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => (body === undefined ? '' : JSON.stringify(body)),
    });
    if (u.includes('/oauth/token')) return answer(200, { access_token: 'plat-tok', expires_in: 3600 });
    if (/\/accounts\/apn_1$/.test(u)) {
      calls.push(`scopes`);
      if (opts.scopes === 'fail') return answer(500, {});
      return answer(200, { id: 'apn_1', authorized_scopes: opts.scopes ?? ['openid', WRITE, READONLY] });
    }
    if (u.includes('/proxy/')) {
      const upstream = Buffer.from(/\/proxy\/([^?]+)/.exec(u)![1]!, 'base64url').toString('utf8');
      calls.push(`${method} ${upstream}`);
      if (method === 'PUT') return answer(opts.put?.status ?? 204, opts.put?.body);
      if (upstream.endsWith('/sitemaps')) {
        if (opts.list === 'fail') return answer(503, { error: { status: 'UNAVAILABLE' } });
        return answer(200, { sitemap: [READ_ENTRY] });
      }
      if (upstream.includes('/sitemaps/')) return answer(200, opts.afterSubmit ?? READ_ENTRY);
    }
    throw new Error(`unexpected fetch: ${method} ${u}`);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

let db: ConvertlyftDb;
let driver: PgDriver;
let server: Server;
let base: string;
let owner: Principal;
let reader: Principal;

async function connectedWorkspace(): Promise<string> {
  const id = (await db.createWorkspace('sitemaps test', 'https://site.example')).workspace_id;
  await grant(db, id, owner, 'owner');
  await grant(db, id, reader, 'member');
  await bindConnection(driver, id, 'google_search_console', 'production', 'apn_1');
  await setConnectionAsset(driver, id, 'google_search_console', 'production', SITE, SITE, 'apn_1');
  return id;
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = (db as unknown as { driver: PgDriver }).driver;
  owner = await seedPrincipal(db, 'owner@site.example');
  reader = await seedPrincipal(db, 'reader@site.example');
});

beforeEach(() => {
  resetConnectDebounceForTesting();
  resetPipedreamTokenCacheForTesting();
});

afterEach(async () => {
  await new Promise((resolve) => server?.close(resolve));
});

afterAll(async () => {
  await new Promise((resolve) => server?.close(resolve));
});

async function boot(opts: FakeOpts = {}): Promise<string[]> {
  const { calls, fetchImpl } = fakeVendors(opts);
  server = createConnectServer({ env: ENV, store: driver, fetchImpl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return calls;
}

type Json = Record<string, any>;
const get = async (path: string, who: Principal = owner): Promise<[number, Json]> => {
  const res = await fetch(`${base}${path}`, { headers: as(who) });
  return [res.status, (await res.json()) as Json];
};
const post = async (path: string, body: unknown, who: Principal = owner): Promise<[number, Json]> => {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: as(who), body: JSON.stringify(body) });
  return [res.status, (await res.json()) as Json];
};

const submissions = (ws: string) =>
  driver.query<Json>('select feedpath, actor_kind, actor_user_id, actor_token_id, result, detail from gsc_sitemap_submissions where workspace_id = $1 order by created_at', [ws]);

describe('GET /connect/google_search_console/sitemaps', () => {
  it('lists each sitemap as Submitted / Read by Google / Processed and keeps the snapshot', async () => {
    const calls = await boot();
    const ws = await connectedWorkspace();
    const [status, body] = await get(`/connect/google_search_console/sitemaps?ws=${ws}`);
    expect(status).toBe(200);
    expect(body.status).toBe('ok');
    expect(body.site).toBe(SITE);
    expect(body.source).toBe('google');
    expect(body.write_access).toBe(true);
    expect(body.suggested).toBe(FEED);
    expect(body.sitemaps).toEqual([
      expect.objectContaining({ path: FEED, stage: 'processed', warnings: 1, errors: 0, contents: [{ type: 'web', submitted: 21 }] }),
    ]);
    // Never "indexed", and never the vendor behind the proxy.
    const text = JSON.stringify(body).toLowerCase();
    expect(text).not.toContain('indexed');
    expect(text).not.toContain('pipedream');
    expect(text).not.toContain('apn_1');
    expect(calls).toContain(`GET https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Asite.example/sitemaps`);
    const kept = await driver.query<Json>('select path, state from gsc_sitemap_status where workspace_id = $1', [ws]);
    expect(kept).toEqual([{ path: FEED, state: expect.objectContaining({ stage: 'processed' }) }]);
  });

  it('?path= reads one sitemap — the re-check after a submit', async () => {
    const calls = await boot();
    const ws = await connectedWorkspace();
    const [status, body] = await get(`/connect/google_search_console/sitemaps?ws=${ws}&path=${encodeURIComponent(FEED)}`);
    expect(status).toBe(200);
    expect(body.sitemaps).toHaveLength(1);
    expect(calls.some((c) => c.startsWith('GET ') && c.endsWith('/sitemaps/https%3A%2F%2Fsite.example%2Fsitemap.xml'))).toBe(true);
  });

  it('when Google cannot be reached, answers what Google last said, marked as stored', async () => {
    await boot();
    const ws = await connectedWorkspace();
    await get(`/connect/google_search_console/sitemaps?ws=${ws}`);
    server.close();
    await boot({ list: 'fail' });
    const [status, body] = await get(`/connect/google_search_console/sitemaps?ws=${ws}`);
    expect(status).toBe(200);
    expect(body.source).toBe('stored');
    expect(body.google).toBe('unavailable');
    expect(body.sitemaps[0].stage).toBe('processed');
    expect(body.checked_at).toEqual(expect.any(String));
  });

  it('read-only scopes say so; unknown scopes say null, never a guess', async () => {
    await boot({ scopes: [READONLY] });
    const ws = await connectedWorkspace();
    expect((await get(`/connect/google_search_console/sitemaps?ws=${ws}`))[1].write_access).toBe(false);
    server.close();
    await boot({ scopes: 'fail' });
    expect((await get(`/connect/google_search_console/sitemaps?ws=${ws}`))[1].write_access).toBeNull();
  });

  it('carries the stored URL inspection facts with a manual Search Console link per page', async () => {
    await boot();
    const ws = await connectedWorkspace();
    const facts = {
      inspection: {
        state: 'connected', property: SITE, day: '2026-10-13', drawn: 2,
        results: [
          { url: 'https://site.example/', verdict: 'PASS', coverageState: 'Submitted and indexed', googleCanonical: null, userCanonical: null, reason: null },
          { url: 'https://site.example/pricing', verdict: null, coverageState: null, googleCanonical: null, userCanonical: null, reason: 'quota' },
        ],
      },
    };
    await driver.exec(
      `insert into seo_audit_runs (workspace_id, status, finished_at, google_facts) values ($1, 'done', now(), $2::jsonb)`,
      [ws, JSON.stringify(facts)],
    );
    const [, body] = await get(`/connect/google_search_console/sitemaps?ws=${ws}`);
    expect(body.inspection.day).toBe('2026-10-13');
    expect(body.inspection.pages).toEqual([
      {
        url: 'https://site.example/', verdict: 'PASS', google_says: 'Submitted and indexed', reason: null,
        inspect_url: 'https://search.google.com/search-console/inspect?resource_id=sc-domain%3Asite.example&id=https%3A%2F%2Fsite.example%2F',
      },
      expect.objectContaining({ url: 'https://site.example/pricing', verdict: null, reason: 'quota' }),
    ]);
  });

  it('409 with the connection state when Search Console is not connected', async () => {
    await boot();
    const id = (await db.createWorkspace('unconnected', 'https://site.example')).workspace_id;
    await grant(db, id, owner, 'owner');
    const [status, body] = await get(`/connect/google_search_console/sitemaps?ws=${id}`);
    expect(status).toBe(409);
    expect(body.status).toBe('disconnected');
  });

  it('a stranger reads nothing', async () => {
    const calls = await boot();
    const ws = await connectedWorkspace();
    const stranger = await seedPrincipal(db, `x${Date.now()}@else.example`);
    const [status] = await get(`/connect/google_search_console/sitemaps?ws=${ws}`, stranger);
    expect(status).toBe(403);
    expect(calls).toEqual([]);
  });
});

describe('POST /connect/google_search_console/sitemaps/submit', () => {
  it('without confirm: a preview, nothing sent to Google, nothing logged', async () => {
    const calls = await boot();
    const ws = await connectedWorkspace();
    const [status, body] = await post('/connect/google_search_console/sitemaps/submit', { ws, feedpath: FEED });
    expect(status).toBe(200);
    expect(body.status).toBe('preview');
    expect(body.feedpath).toBe(FEED);
    expect(body.write_access).toBe(true);
    expect(calls.some((c) => c.startsWith('PUT '))).toBe(false);
    expect(await submissions(ws)).toEqual([]);
  });

  it('confirm:true submits through the proxy, logs who/when/what/result, and answers the state', async () => {
    const calls = await boot({ afterSubmit: { path: FEED, lastSubmitted: '2026-10-14T12:00:00Z', isPending: true } });
    const ws = await connectedWorkspace();
    const [status, body] = await post('/connect/google_search_console/sitemaps/submit', { ws, feedpath: FEED, confirm: true });
    expect(status).toBe(200);
    expect(body.status).toBe('submitted');
    expect(body.sitemap).toEqual(expect.objectContaining({ path: FEED, stage: 'submitted', readAt: null }));
    expect(calls).toContain(`PUT https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Asite.example/sitemaps/https%3A%2F%2Fsite.example%2Fsitemap.xml`);
    expect(await submissions(ws)).toEqual([
      { feedpath: FEED, actor_kind: 'person', actor_user_id: owner.userId, actor_token_id: null, result: 'submitted', detail: null },
    ]);
    expect(JSON.stringify(body).toLowerCase()).not.toContain('indexed');
  });

  it('defaults to the suggested /sitemap.xml when no sitemap is named', async () => {
    const calls = await boot();
    const ws = await connectedWorkspace();
    const [, body] = await post('/connect/google_search_console/sitemaps/submit', { ws, confirm: true });
    expect(body.status).toBe('submitted');
    expect(calls.some((c) => c.startsWith('PUT ') && c.endsWith('https%3A%2F%2Fsite.example%2Fsitemap.xml'))).toBe(true);
  });

  it('read-only connection: needs_write_access, nothing sent to Google, the press is logged', async () => {
    const calls = await boot({ scopes: [READONLY] });
    const ws = await connectedWorkspace();
    const [status, body] = await post('/connect/google_search_console/sitemaps/submit', { ws, feedpath: FEED, confirm: true });
    expect(status).toBe(409);
    expect(body.status).toBe('needs_write_access');
    expect(calls.some((c) => c.startsWith('PUT '))).toBe(false);
    expect((await submissions(ws)).map((r) => r.result)).toEqual(['needs_write_access']);
  });

  it('Google refusing for missing scopes reads as needs_write_access too', async () => {
    await boot({ put: { status: 403, body: { error: { status: 'PERMISSION_DENIED', details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } } } });
    const ws = await connectedWorkspace();
    const [status, body] = await post('/connect/google_search_console/sitemaps/submit', { ws, feedpath: FEED, confirm: true });
    expect(status).toBe(409);
    expect(body.status).toBe('needs_write_access');
  });

  it('Google refusing the account (not an owner of the property) is said in plain words', async () => {
    await boot({ put: { status: 403, body: { error: { status: 'PERMISSION_DENIED', message: 'User does not have sufficient permission' } } } });
    const ws = await connectedWorkspace();
    const [status, body] = await post('/connect/google_search_console/sitemaps/submit', { ws, feedpath: FEED, confirm: true });
    expect(status).toBe(409);
    expect(body.status).toBe('refused');
    expect(body.message).toMatch(/Owner or Full/);
    expect((await submissions(ws))[0]).toEqual(expect.objectContaining({ result: 'refused', detail: '403 PERMISSION_DENIED' }));
  });

  it('a sitemap outside the property is refused before any call', async () => {
    const calls = await boot();
    const ws = await connectedWorkspace();
    const [status, body] = await post('/connect/google_search_console/sitemaps/submit', { ws, feedpath: 'https://evil.example/sitemap.xml', confirm: true });
    expect(status).toBe(400);
    expect(body.error).toBe('bad_sitemap_url');
    expect(calls).toEqual([]);
  });

  it('a read-only member cannot submit', async () => {
    const calls = await boot();
    const ws = await connectedWorkspace();
    const [status] = await post('/connect/google_search_console/sitemaps/submit', { ws, feedpath: FEED, confirm: true }, reader);
    expect(status).toBe(403);
    expect(calls).toEqual([]);
  });
});
