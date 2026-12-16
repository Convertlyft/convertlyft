/**
 * CVL-463 (CVL-446 follow-up, 10-24 comment 3): cvl_site_pages carries each page's in-links and the crawler's orphan
 * verdict from the link graph stored with the crawl, so internal-link work needs no repo script.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sitePages } from '../lib/tools/site';

const ROWS = [
  { url: 'https://example.shop/', statusCode: 200, title: 'Home', description: null, h1: null, wordCount: 10, issueCount: 0, worstSeverity: null, indexable: true },
  { url: 'https://example.shop/lost', statusCode: 200, title: 'Lost', description: null, h1: null, wordCount: 10, issueCount: 0, worstSeverity: null, indexable: true },
  { url: 'https://example.shop/maybe', statusCode: 200, title: 'Maybe', description: null, h1: null, wordCount: 10, issueCount: 0, worstSeverity: null, indexable: true },
  { url: 'https://example.shop/old', statusCode: 301, title: null, description: null, h1: null, wordCount: 0, issueCount: 0, worstSeverity: null, indexable: false },
];
const LINKS = { inlinks: { 'https://example.shop/': ['https://example.shop/lost', 'https://example.shop/a', 'https://example.shop/a'] }, orphans: ['https://example.shop/lost'],
  orphansUnverified: ['https://example.shop/maybe'] };

let server: Server;
beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(url.pathname === '/api/crawl/pages' ? { total: ROWS.length, offset: 0, limit: 60, rows: ROWS } : {}));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.SEO_SPIDER_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.SEO_SPIDER_CRAWLER_TOKEN = 'test-crawler-token';
});
afterAll(async () => {
  delete process.env.SEO_SPIDER_BASE_URL;
  delete process.env.SEO_SPIDER_CRAWLER_TOKEN;
  await new Promise<void>((r) => server.close(() => r()));
});

/** Two of the pages typed Product pages (confirmed), for the list narrowed by `type`. */
const TYPED = [
  { path_key: '/', type: 'product', status: 'confirmed', platform_certain: false },
  { path_key: '/lost', type: 'product', status: 'confirmed', platform_certain: false },
  { path_key: '/maybe', type: 'about', status: 'confirmed', platform_certain: false },
];
const ctx = (summary: unknown) => ({
  workspaceId: '00000000-0000-4000-8000-000000000463',
  db: { query: async (sql: string) => (sql.includes('from seo_audit_runs')
    ? [{ task_id: 'run-463', status: 'done', provider: 'spider', started_at: '2026-10-30T00:00:00Z', finished_at: '2026-10-30T00:05:00Z', summary }]
    : sql.includes('from page_types') ? TYPED : []) as never },
  principal: { kind: 'pat' },
}) as never;

describe('cvl_site_pages in-links (CVL-463)', () => {
  it('each read page says how many links reach it from other crawled pages, and the crawler\'s orphan verdict (null when unproven)', async () => {
    const out = (await sitePages.run(ctx({ links: LINKS }), {})) as { pages: Array<Record<string, unknown>> };
    expect(out.pages.map((p) => [p.path, p.in_links, p.orphan])).toEqual([['/', 3, false], ['/lost', 0, true], ['/maybe', 0, null], ['/old', undefined, undefined]]);
  });

  it('a crawl that kept no link graph says nothing about links, never 0', async () => {
    const out = (await sitePages.run(ctx(null), {})) as { pages: Array<Record<string, unknown>> };
    expect(out.pages.every((p) => !('in_links' in p) && !('orphan' in p))).toBe(true);
  });

  it('CVL-872 S6: a graph stored as counts reads the same as one stored as lists', async () => {
    const out = (await sitePages.run(ctx({ links: { ...LINKS, inlinks: { 'https://example.shop/': 3 } } }), {})) as { pages: Array<Record<string, unknown>> };
    expect(out.pages.map((p) => [p.path, p.in_links, p.orphan])).toEqual([['/', 3, false], ['/lost', 0, true], ['/maybe', 0, null], ['/old', undefined, undefined]]);
  });

  // CVL-463 (carry note, parked "after #1833"): the list narrowed by page type carries the same two facts, so "which
  // product pages are orphans" is one read, not two.
  it('the list narrowed by page type carries in_links and orphan too, read from the same graph', async () => {
    const out = (await sitePages.run(ctx({ links: LINKS }), { type: 'product' })) as { pages: Array<Record<string, unknown>> };
    expect(out.pages.map((p) => [p.path, p.in_links, p.orphan])).toEqual([['/', 3, false], ['/lost', 0, true]]);
  });

  it('narrowed by type, a crawl that kept no link graph says nothing about links, never 0', async () => {
    const out = (await sitePages.run(ctx(null), { type: 'product' })) as { pages: Array<Record<string, unknown>> };
    expect(out.pages.map((p) => p.path)).toEqual(['/', '/lost']);
    expect(out.pages.every((p) => !('in_links' in p) && !('orphan' in p))).toBe(true);
  });
});
