// CVL-463 (review r2 of #1870): cvl_seo_audit's sample_paths, through the door: the expected pages issue-types finds
// (expectedOf's urls) and the owner's Not a problem marks (pageMarks), merged in seo.ts, are never named as samples.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { openDriver, type PgDriver } from '../../../packages/db/src/driver';
import { upsertReadings, type Reading } from '../../../packages/db/src/page-types/store';
import { createRoomActions } from '../../web/seo-room-actions.mjs';
import { seoAudit } from '../lib/tools/seo';

const ENV = { SEO_SPIDER_BASE_URL: 'https://spider.test', SEO_SPIDER_CRAWLER_TOKEN: 'spider-token-0123456789' };
const SITE = 'https://shop.example';
const [CHECKOUT, DEMO, HOME, ABOUT] = [`${SITE}/checkout`, `${SITE}/demo`, `${SITE}/`, `${SITE}/about`];
let db: PgDriver;
beforeAll(async () => { db = await openDriver({ memory: true }); }, 120_000);
afterAll(async () => { await db?.close(); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const pool = () => ({ query: (sql: string, params?: unknown[]) => db.query(sql, params).then((rows) => ({ rows })) });
const reading = (path: string, type: string): Reading => ({
  pathKey: path, url: `${SITE}${path}`, status: 'estimated', type, candidates: null, facts: {}, notSortedReason: null,
  platformCertain: true, basis: 'platform', rulesType: type, askedType: null, fingerprint: 'f', runId: 'spider-run-s',
} as unknown as Reading);

describe('cvl_seo_audit sample_paths through the door (review r2 of #1870)', () => {
  it('skips an expected noindex page (checkout) and a page the owner marked Not a problem, and names the rest', async () => {
    const pages = [CHECKOUT, DEMO, HOME, ABOUT];
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      const all = url.searchParams.get('issueId') === 'blocked-by-directive' ? pages : [];
      const limit = Number(url.searchParams.get('limit'));
      const offset = Number(url.searchParams.get('offset') ?? 0);
      return new Response(JSON.stringify({ total: all.length, rows: all.slice(offset, offset + limit).map((u) => ({ url: u })) }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubEnv('SEO_SPIDER_BASE_URL', ENV.SEO_SPIDER_BASE_URL);
    vi.stubEnv('SEO_SPIDER_CRAWLER_TOKEN', ENV.SEO_SPIDER_CRAWLER_TOKEN);
    const [w] = await db.query<{ id: string }>(`insert into workspaces (name, public_key, secret_key, site_url) values ('samples-door', gen_random_uuid()::text, gen_random_uuid()::text, $1) returning id::text`, [SITE]);
    const ws = w!.id;
    const summary = { documents: 4, issues: [{ issueId: 'blocked-by-directive', title: 'Kept out of search', severity: 'warning', pageCount: 4, scope: 'page', samples: pages }] };
    await db.query(`insert into seo_audit_runs (workspace_id, task_id, status, provider, source, pages, summary, started_at, finished_at)
                    values ($1, 'spider-run-s', 'done', 'spider', 'app', null, $2::jsonb, now(), now())`, [ws, JSON.stringify(summary)]);
    await upsertReadings(db, ws, [reading('/checkout', 'checkout'), reading('/demo', 'product'), reading('/', 'home'), reading('/about', 'about')]);
    const actions = createRoomActions({ pool: pool(), bust: () => {}, chain: null, env: ENV }) as any;
    expect(await actions['issue-on-purpose'](ws, { issueId: 'blocked-by-directive', page: DEMO })).toMatchObject({ ok: true, page: DEMO });

    const out = await seoAudit.run({ db, workspaceId: ws } as never, {}) as Record<string, any>;
    const finding = out.findings.find((f: any) => f.id === 'blocked-by-directive');
    expect(finding.pages).toBe(2);
    expect(finding.sample_paths).toEqual(['/', '/about']);
  });
});
