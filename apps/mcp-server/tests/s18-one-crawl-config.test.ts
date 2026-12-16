// CVL-461 S18 — THE SAME SCAN FROM EVERY DOOR, a contract test. One workspace with a saved page cap, a custom rule
// and its own robots.txt rules; a Search Console seed list (stubbed at its one reader). The four doors that start a
// site crawl — the room's button without a cap (Keywords, the setup wizard), the schedule (the saved cap), the claim
// of a free scan, and the MCP tool cvl_run_crawl — each start one, and the spider (a loopback server) records what it
// was sent. With seo_one_crawl_config ON every door sends the same pages, seeds and rules; OFF they differ as before.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bigCrawlBusyReason } from '../../web/seo-crawl-defaults.mjs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { createWorkspace } from '../../../packages/db/src/seed';
import { resetFlagReadersForTesting } from '../../../packages/db/src/runtime-flags';

const SEEDS = ['https://example.shop/from-search-1', 'https://example.shop/from-search-2'];
vi.mock('../../web/seo-gsc-seeds.mjs', async (orig) => ({
  ...(await orig() as object),
  // Seeds are the site's: a door that crawls another address gets none, so a wrong address shows here.
  // S43: the owner proved the site in Search Console when the test says so (globalThis, read inside the hoisted mock).
  gscSeedsFor: async (_p: unknown, _w: unknown, _e: unknown, url: string, limit: number) => ({ seeds: url === 'https://example.shop' ? SEEDS.slice(0, limit) : [], reason: null,
    ...((globalThis as { s18Verified?: boolean }).s18Verified ? { verified: true } : {}) }),
}));
vi.mock('../../web/seo-spider-client.mjs', async (orig) => ({
  ...(await orig() as object),
  // The claim reads its free scan back first (the public scan tenant); here, a finished 16-page scan of the site.
  spiderStatus: async () => ({ run: { status: 'done', startUrl: 'https://example.shop/' }, documents: 16, pageCount: 16, issues: [] }),
  spiderAllNativeRows: async () => ({ rows: [], truncated: false, site: [] }),
  spiderAgentReadiness: async () => null,
}));

let server: Server;
let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let flagOn = false;
const starts: Array<Record<string, any>> = [];
const pool = () => ({ query: async (sql: string, p?: unknown[]) => ({ rows: await driver.query(sql, p as never) }) });

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url?.startsWith('/api/crawl/start')) starts.push(JSON.parse(body));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ runId: `run-${starts.length}`, config: { maxPages: 1 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.SEO_SPIDER_BASE_URL = base;
  process.env.SEO_SPIDER_CRAWLER_TOKEN = 'test-token';
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
  const created: any = await createWorkspace(driver, 's18-one-config');
  ws = created.workspace_id ?? created.id;
  await driver.exec(`update workspaces set site_url = 'https://example.shop' where id = $1`, [ws]);
  await driver.exec(`insert into seo_site_context (workspace_id, crawl_max_pages) values ($1, 300)
                     on conflict (workspace_id) do update set crawl_max_pages = 300`, [ws]);
  await driver.exec(`insert into seo_custom_rules (workspace_id, purpose, name, kind, expression, source, negate)
                     values ($1, 'extract', 'Price', 'css', '.price', 'raw', false)`, [ws]);
  await driver.exec(`insert into seo_site_access (workspace_id, custom_robots_txt) values ($1, 'User-agent: *\nDisallow: /cart')`, [ws]);
});
afterAll(async () => { await db.close(); server.close(); });

/** What a crawl start sent: the address (as an origin), the config and the seeds. */
const shape = (b: Record<string, any>) => ({ url: new URL(b.url).origin, config: b.config ?? {}, seeds: b.gsc?.seeds ?? [] });

async function fromEveryDoor() {
  starts.length = 0;
  resetFlagReadersForTesting();
  await driver.exec(`insert into runtime_flags (name, enabled) values ('seo_one_crawl_config', $1)
                     on conflict (name) do update set enabled = excluded.enabled`, [flagOn]);
  // A plain-ESM module with no declarations; the MCP project does not type-check JavaScript, so it is loaded by name.
  const auditModule = '../../web/seo-actions-audit.mjs';
  const { createAuditActions } = (await import(/* @vite-ignore */ auditModule)) as { createAuditActions: (ctx: unknown) => Record<'run-audit' | 'claim-scan', (ws: string, body: unknown) => Promise<unknown>> };
  const audit = createAuditActions({ pool: pool(), env: process.env, bust: () => {}, primaryRankMarket: async () => null,
    isFlagOn: async () => flagOn } as never);
  const done = async () => driver.exec(`update seo_audit_runs set status = 'done' where workspace_id = $1 and status = 'posted'`, [ws]);
  await audit['run-audit'](ws, {}); await done();                                   // the button, no cap sent
  await audit['run-audit'](ws, { max_crawl_pages: 300 }); await done();             // the schedule, the saved cap
  // CVL-872: the free crawl is once per workspace, so every pass here is a first claim.
  await driver.exec(`delete from seo_audit_runs where workspace_id = $1 and source = 'free-scan'`, [ws]);
  await audit['claim-scan'](ws, { scan_id: `scan-${flagOn}` }); await done();       // the claim of a free scan
  const { runCrawl } = await import('../lib/tools/site');
  await runCrawl.run({ db: driver, workspaceId: ws, scopes: [], scopedWorkspaceId: null,
    principal: { kind: 'pat', tokenId: 't', name: 'laptop', expiresAt: '2099-01-01T00:00:00Z', isDemo: false } } as never, {});
  await done();
  return starts.map(shape);
}

describe('the same scan from every door (seo_one_crawl_config)', () => {
  it('ON: the same address, seeds and rules from all four doors; the same pages but for the free claim', async () => {
    flagOn = true;
    const sent = await fromEveryDoor();
    expect(sent).toHaveLength(4);
    // The free claim reads CRAWL_MAX_PAGES (5,000, CVL-872 owner Q-872cap = 1) with a big crawl's 8 hours; all else is the button's.
    const [button, schedule, claim, mcp] = sent;
    expect(schedule).toEqual(button);
    const { maxSeconds: claimSeconds, ...claimConfig } = claim!.config;
    expect({ ...claim, config: { ...claimConfig, maxPages: 300 } }).toEqual(button);
    expect(claimSeconds).toBe(28800);
    // The MCP door runs on the dashboard's pool, which may not read seo_custom_rules (0211): the button's crawl but
    // its custom rules, until a grant says otherwise.
    const { customExtract: _e, customSearch: _s, ...buttonNoCustom } = button!.config;
    expect(mcp).toEqual({ ...button, config: buttonNoCustom });
    expect(claim!.config.maxPages).toBe(5000);
    expect(sent[0]!.config.maxPages).toBe(300);
    expect(sent[0]!.seeds).toEqual(SEEDS);
    expect(sent[0]!.config.customRobotsTxt).toContain('Disallow: /cart');
    expect(JSON.stringify(sent[0]!.config)).toContain('.price');
  });
  it('OFF: as before — the button 50, the claim 5,000 (CVL-872) with no seeds or rules, the MCP door 100 with none', async () => {
    flagOn = false;
    const [button, schedule, claim, mcp] = await fromEveryDoor();
    expect(button!.config.maxPages).toBe(50);
    expect(schedule!.config.maxPages).toBe(300);
    expect(claim).toMatchObject({ config: { maxPages: 5000 }, seeds: [] });
    expect(claim!.config).not.toHaveProperty('customRobotsTxt');
    expect(mcp).toMatchObject({ config: { maxPages: 100 }, seeds: [] });
    expect(mcp!.config).not.toHaveProperty('customRobotsTxt');
  });
});

describe('the in-app chat offers the same crawl', () => {
  it('ON, unasked: the saved cap; OFF: its own 100', async () => {
    const { crawlOnPress } = await import('../../connect-server/lib/ask-actions-outward');
    const pagesOf = async (on: boolean) => {
      resetFlagReadersForTesting();
      await driver.exec(`insert into runtime_flags (name, enabled) values ('seo_one_crawl_config', $1)
                         on conflict (name) do update set enabled = excluded.enabled`, [on]);
      const out = await crawlOnPress().run({ db: driver, workspaceId: ws } as never, {}) as { execute: { args: { max_crawl_pages: number } } };
      return out.execute.args.max_crawl_pages;
    };
    expect(await pagesOf(true)).toBe(300);
    expect(await pagesOf(false)).toBe(100);
  });
});

describe('the builder on a pool without the custom-rules grant (the dashboard role, 0211)', () => {
  it('builds without custom rules, and says so, rather than failing the crawl', async () => {
    const { crawlExtras } = await import('../../web/seo-crawl-config.mjs');
    const denied = { query: async (sql: string, p?: unknown[]) => {
      if (/seo_custom_rules/.test(sql)) throw Object.assign(new Error('permission denied for table seo_custom_rules'), { code: '42501' });
      return { rows: await driver.query(sql, p as never) };
    } };
    // A reader that asks the table, as seo-actions-custom.mjs readCustomRules does; this pool refuses it.
    const readRules = async (p: typeof denied, w: string) => (await p.query('select * from seo_custom_rules where workspace_id = $1', [w])).rows;
    const out = await crawlExtras(denied, process.env, ws, 'https://example.shop', 300, { login: false, readRules: readRules as never });
    expect('rules' in out && out.customUnreadable).toBe(true);
    expect('rules' in out && JSON.stringify(out.rules)).toContain('Disallow: /cart');
  });
});

describe('a site its owner proved in Search Console (S43 verifiedOwner)', () => {
  it('ON: the MCP door sends verifiedOwner as the button does; OFF: neither door', async () => {
    (globalThis as { s18Verified?: boolean }).s18Verified = true;
    // The earlier doors' crawls spent the month's free pages; a crawl past them waits for a confirmed cost (#90).
    await driver.exec(`delete from seo_audit_runs where workspace_id = $1`, [ws]);
    try {
      flagOn = true;
      const [button, , , mcp] = await fromEveryDoor();
      expect(button!.config.verifiedOwner).toBe(true);
      const { customExtract: _e, customSearch: _s, ...buttonNoCustom } = button!.config;
      expect(mcp).toEqual({ ...button, config: buttonNoCustom });
      flagOn = false;
      const [, , , mcpOff] = await fromEveryDoor();
      expect(mcpOff!.config).not.toHaveProperty('verifiedOwner');
    } finally { delete (globalThis as { s18Verified?: boolean }).s18Verified; }
  });
});

describe('a site with a saved login (flag ON)', () => {
  it('the claim sends the login; cvl_run_crawl refuses the site and never reads the secret', async () => {
    flagOn = true;
    resetFlagReadersForTesting();
    await driver.exec(`insert into runtime_flags (name, enabled) values ('seo_one_crawl_config', true)
                       on conflict (name) do update set enabled = true`);
    await driver.exec(`update seo_site_access set login_kind = 'basic', login_origin = 'https://example.shop',
                       login_secret_id = gen_random_uuid() where workspace_id = $1`, [ws]);
    const reveals: string[] = [];
    // pglite has no vault: the reveal is answered here, and every call to it is counted.
    const revealing = (q: (sql: string, p?: unknown[]) => Promise<unknown>) => async (sql: string, p?: unknown[]) => {
      if (/seo_site_login_reveal/.test(sql)) {
        reveals.push(sql);
        return [{ login_kind: 'basic', login_origin: 'https://example.shop', login_url: null,
          secret: JSON.stringify({ username: 's18-user', password: 's18-pass' }) }];
      }
      return q(sql, p);
    };
    try {
      starts.length = 0;
      await driver.exec(`delete from seo_audit_runs where workspace_id = $1 and source = 'free-scan'`, [ws]); // CVL-872: a first claim
      const auditModule = '../../web/seo-actions-audit.mjs';
      const { createAuditActions } = (await import(/* @vite-ignore */ auditModule)) as { createAuditActions: (ctx: unknown) => Record<'claim-scan', (ws: string, body: unknown) => Promise<unknown>> };
      const query = revealing((sql, p) => driver.query(sql, p as never));
      const audit = createAuditActions({ pool: { query: async (sql: string, p?: unknown[]) => ({ rows: await query(sql, p) }) },
        env: process.env, bust: () => {}, primaryRankMarket: async () => null, isFlagOn: async () => true } as never);
      await audit['claim-scan'](ws, { scan_id: 'scan-login' });
      expect(starts).toHaveLength(1);
      expect(JSON.stringify(starts[0])).toContain('s18-user');
      expect(reveals).toHaveLength(1);

      await driver.exec(`update seo_audit_runs set status = 'done' where workspace_id = $1 and status = 'posted'`, [ws]);
      reveals.length = 0;
      starts.length = 0;
      const db = new Proxy(driver, { get: (t, k) => (k === 'query' ? revealing((sql, p) => t.query(sql, p as never)) : Reflect.get(t, k)) });
      const { runCrawl } = await import('../lib/tools/site');
      await expect(runCrawl.run({ db, workspaceId: ws, scopes: [], scopedWorkspaceId: null,
        principal: { kind: 'pat', tokenId: 't', name: 'laptop', expiresAt: '2099-01-01T00:00:00Z', isDemo: false } } as never, {}))
        .rejects.toThrow(/saved login/);
      expect(starts).toHaveLength(0);
      expect(reveals).toHaveLength(0);
    } finally {
      await driver.exec(`update seo_site_access set login_kind = null, login_origin = null, login_secret_id = null
                         where workspace_id = $1`, [ws]);
      await driver.exec(`update seo_audit_runs set status = 'done' where workspace_id = $1 and status = 'posted'`, [ws]);
    }
  });
});

describe('CVL-872: the free claim reads up to 5,000 pages, once per workspace', () => {
  it('a first claim reads up to 5,000 pages for 8 hours and saves no number for the site; a later claim keeps its scan and starts no crawl', async () => {
    flagOn = true;
    await driver.exec(`delete from seo_audit_runs where workspace_id = $1 and source = 'free-scan'`, [ws]);
    await driver.exec(`update seo_site_context set crawl_max_pages = null where workspace_id = $1`, [ws]);
    const auditModule = '../../web/seo-actions-audit.mjs';
    const { createAuditActions } = (await import(/* @vite-ignore */ auditModule)) as { createAuditActions: (ctx: unknown) => Record<'claim-scan', (ws: string, body: unknown) => Promise<unknown>> };
    const audit = createAuditActions({ pool: pool(), env: process.env, bust: () => {}, primaryRankMarket: async () => null, isFlagOn: async () => true } as never);
    const saved = async () => ((await driver.query(`select crawl_max_pages from seo_site_context where workspace_id = $1`, [ws] as never)) as Array<{ crawl_max_pages: number | null }>)[0]?.crawl_max_pages;
    try {
      starts.length = 0;
      expect(await audit['claim-scan'](ws, { scan_id: 'scan-872-first' })).toMatchObject({ crawlStarted: true, maxCrawlPages: 5000 });
      expect(starts.map((s) => s.config.maxPages)).toEqual([5000]);
      expect(starts[0]!.config.maxSeconds).toBe(28800); // CVL-872: a crawl over 500 pages stops at 8 hours
      expect(await saved()).toBeNull(); // Q-872cap: the site's crawls read CRAWL_DEFAULT (5,000) until its owner picks a number
      expect(await audit['claim-scan'](ws, { scan_id: 'scan-872-later' })).toMatchObject({ status: 'claimed', crawlStarted: false, note: 'Your scan is here.' });
      expect(starts).toHaveLength(1);
    } finally {
      await driver.exec(`update seo_site_context set crawl_max_pages = 300 where workspace_id = $1`, [ws]);
      await driver.exec(`update seo_audit_runs set status = 'done' where workspace_id = $1 and status = 'posted'`, [ws]);
    }
  });

  it('S6 list gone (Q-872cap = 1): SEO_FIRST_CRAWL_5000_WORKSPACES changes nothing; a listed workspace\'s claim is everyone\'s', async () => {
    await driver.exec(`delete from seo_audit_runs where workspace_id = $1 and source = 'free-scan'`, [ws]);
    await driver.exec(`update seo_site_context set crawl_max_pages = null where workspace_id = $1`, [ws]);
    const auditModule = '../../web/seo-actions-audit.mjs';
    const { createAuditActions } = (await import(/* @vite-ignore */ auditModule)) as { createAuditActions: (ctx: unknown) => Record<'claim-scan', (ws: string, body: unknown) => Promise<unknown>> };
    const env = { ...process.env, SEO_FIRST_CRAWL_5000_WORKSPACES: ` 00000000-0000-4000-8000-000000000000, ${ws.toUpperCase()} ` };
    const audit = createAuditActions({ pool: pool(), env, bust: () => {}, primaryRankMarket: async () => null, isFlagOn: async () => true } as never);
    const saved = async () => ((await driver.query(`select crawl_max_pages from seo_site_context where workspace_id = $1`, [ws] as never)) as Array<{ crawl_max_pages: number | null }>)[0]?.crawl_max_pages;
    try {
      starts.length = 0;
      expect(await audit['claim-scan'](ws, { scan_id: 'scan-872-s6' })).toMatchObject({ crawlStarted: true, maxCrawlPages: 5000,
        note: 'Your scan is here, and a crawl of up to 5,000 pages of your site is running. It does not count toward your 5,000 pages this month.' });
      expect(starts.map((s) => [s.config.maxPages, s.config.maxSeconds])).toEqual([[5000, 28800]]);
      expect(await saved()).toBeNull(); // nothing seeded: the weekly crawl and the button read CRAWL_DEFAULT, 5,000
    } finally {
      await driver.exec(`update seo_site_context set crawl_max_pages = 300 where workspace_id = $1`, [ws]);
      await driver.exec(`update seo_audit_runs set status = 'done' where workspace_id = $1 and status = 'posted'`, [ws]);
    }
  });

  it('Q-872-big3 a1: while 3 big crawls run, the claim\'s free crawl still starts; the button\'s big crawl gets the one line', async () => {
    flagOn = true;
    // The earlier doors' crawls spent the month's free pages; this test is about the cap, not the price.
    await driver.exec(`delete from seo_audit_runs where workspace_id = $1`, [ws]);
    for (const id of ['s18-big-1', 's18-big-2', 's18-big-3']) {
      await driver.exec(`insert into spider.runs (id, start_url, status, max_pages, heartbeat_at) values ($1, 'https://e.com/', 'running', 5000, extract(epoch from now())::bigint)`, [id]);
    }
    const auditModule = '../../web/seo-actions-audit.mjs';
    const { createAuditActions } = (await import(/* @vite-ignore */ auditModule)) as { createAuditActions: (ctx: unknown) => Record<'run-audit' | 'claim-scan', (ws: string, body: unknown) => Promise<unknown>> };
    const audit = createAuditActions({ pool: pool(), env: process.env, bust: () => {}, primaryRankMarket: async () => null, isFlagOn: async () => true } as never);
    try {
      starts.length = 0;
      expect(await audit['run-audit'](ws, { max_crawl_pages: 5000 })).toEqual({ _status: 429, status: 'refused', reason: bigCrawlBusyReason(3) });
      expect(starts).toHaveLength(0);
      expect(await audit['claim-scan'](ws, { scan_id: 'scan-872-a1' })).toMatchObject({ crawlStarted: true, maxCrawlPages: 5000 });
      expect(starts.map((s) => s.config.maxPages)).toEqual([5000]);
    } finally {
      await driver.exec(`delete from spider.runs where id like 's18-big-%'`);
      await driver.exec(`update seo_audit_runs set status = 'done' where workspace_id = $1 and status = 'posted'`, [ws]);
    }
  });

  it('S4c: a claim into a site with no address on record gives it the scan address (the weekly crawl reads it), keeps one it has, and says nothing has arrived yet', async () => {
    await driver.exec(`delete from seo_audit_runs where workspace_id = $1 and source = 'free-scan'`, [ws]);
    await driver.exec(`update workspaces set site_url = null where id = $1`, [ws]);
    const auditModule = '../../web/seo-actions-audit.mjs';
    const { createAuditActions } = (await import(/* @vite-ignore */ auditModule)) as { createAuditActions: (ctx: unknown) => Record<'claim-scan', (ws: string, body: unknown) => Promise<unknown>> };
    const audit = createAuditActions({ pool: pool(), env: process.env, bust: () => {}, primaryRankMarket: async () => null, isFlagOn: async () => true } as never);
    const site = async () => ((await driver.query(`select site_url from workspaces where id = $1`, [ws] as never)) as Array<{ site_url: string | null }>)[0]?.site_url;
    try {
      expect(await audit['claim-scan'](ws, { scan_id: 'scan-872-s4c-none' })).toMatchObject({ status: 'claimed', crawlStarted: true, tagless: true });
      expect(await site()).toBe('https://example.shop');
      await driver.exec(`update workspaces set site_url = 'https://example.shop/' where id = $1`, [ws]);
      await audit['claim-scan'](ws, { scan_id: 'scan-872-s4c-kept' });
      expect(await site()).toBe('https://example.shop/');
    } finally {
      await driver.exec(`update workspaces set site_url = 'https://example.shop' where id = $1`, [ws]);
      await driver.exec(`update seo_audit_runs set status = 'done' where workspace_id = $1 and status = 'posted'`, [ws]);
    }
  });
});
