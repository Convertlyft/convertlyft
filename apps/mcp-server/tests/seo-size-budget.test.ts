/**
 * Backlog 115 (SEO part) — EVERY SEO READING FITS THE DOOR, at its default and
 * at its largest page. The door refuses an answer over 25k tokens rather than
 * cut it (response-budget.ts), so a reading whose biggest page is over the
 * ceiling is a reading that cannot be had. Each case below builds the largest
 * page a tool can return, with long realistic values, and sizes it the way the
 * door does (pretty-printed). The defaults must also sit well under it.
 */
import { describe, expect, it } from 'vitest';
import { RESPONSE_TOKEN_CEILING, estimateTokens } from '../lib/response-budget';
import { auditView, AUDIT_PAGE_ROWS_MAX } from '../lib/tools/seo-audit-view';
import { BLOB_ROWS_MAX, ROOM_PAGE, tidyOpportunityRow, competitorsBlob, keywordsBlob, roomPage, tidyCompetitorRow, tidyKeywordRow } from '../lib/tools/seo-shape';
import { compactIssues } from '../lib/tools/page-issues';
import { slice } from '../lib/tools/paging';

const long = (n: number, s = 'word ') => s.repeat(Math.ceil(n / s.length)).slice(0, n);
const url = (i: number) => `https://www.example-shop-with-a-long-name.com/collections/category-${i}/products/a-fairly-long-product-handle-${i}`;

const DEFAULT_SHARE = 0.5; // a default answer sits at most half way to the ceiling

describe('SEO readings stay under the 25k-token ceiling at their largest page (backlog 115)', () => {
  it('cvl_seo_audit: default summary, and 100 page rows', () => {
    const issues = Array.from({ length: 150 }, (_, i) => ({
      issueId: `issue-id-number-${i}`, title: long(60), fix: long(600), severity: 'warning', category: 'content', scope: 'page',
      pageCount: 500 - i, affectedPercent: 20, samples: Array.from({ length: 10 }, (_, j) => url(j)), evidence: { [url(0)]: long(120) },
    }));
    const pages = Array.from({ length: 500 }, (_, i) => ({ url: url(i), statusCode: 200, title: long(70), description: long(160), h1: long(60), wordCount: 900, issueCount: 12 }));
    const run = { id: 'r', taskId: 't', status: 'done', provider: 'spider', source: 'app', summary: { contract: 'native-1', documents: 480, rows: 500, issues, score: { overall: { display: 70 } } }, pages };
    const blob = {
      siteUrl: 'https://example.com', latest: run, siteLatest: null, measured: null, previous: null,
      pixel: { from: 'a', to: 'b', paths: Array.from({ length: 1000 }, (_, i) => ({ path: `/p/${i}`, sessions: i })) },
      runs: Array.from({ length: 20 }, (_, i) => ({ id: `run-${i}`, status: 'done', startedAt: 'x', finishedAt: 'y', score: { display: 70 } })),
      changes: { runId: 'r', groups: Array.from({ length: 60 }, (_, i) => ({ change: 'new', issueId: `issue-${i}`, pages: 3, urls: [url(1)] })) },
    };
    expect(estimateTokens(auditView(blob, {}))).toBeLessThan(RESPONSE_TOKEN_CEILING * DEFAULT_SHARE);
    expect(estimateTokens(auditView(blob, { limit: AUDIT_PAGE_ROWS_MAX }))).toBeLessThan(RESPONSE_TOKEN_CEILING);
  });
  it('cvl_seo_audit with every finding in a layout (CVL-461 S12, seo_layout_items), at its largest page', () => {
    const issues = Array.from({ length: 150 }, (_, i) => ({
      issueId: `issue-id-number-${i}`, title: long(60), fix: long(600), severity: 'warning', category: 'content', scope: 'page',
      pageCount: 500 - i, affectedPercent: 20, samples: Array.from({ length: 10 }, (_, j) => url(j)), evidence: { [url(0)]: long(120) },
    }));
    const pattern = '/collections/{slug}/products/a-fairly-long-product-handle-{slug}';
    const templates = { list: [{ id: 't', urlPattern: pattern, pages: 500, examples: [url(1)],
      templateIssues: issues.map((i) => ({ issueId: i.issueId, pages: i.pageCount })) }] };
    const pages = Array.from({ length: 500 }, (_, i) => ({ url: url(i), statusCode: 200, title: long(70), description: long(160), h1: long(60), wordCount: 900, issueCount: 12 }));
    const run = { id: 'r', taskId: 't', status: 'done', provider: 'spider', source: 'app', summary: { contract: 'native-1', documents: 480, rows: 500, issues, templates, score: { overall: { display: 70 } } }, pages };
    const blob = {
      siteUrl: 'https://example.com', latest: run, siteLatest: null, measured: null, previous: null, layoutItems: true,
      pixel: { from: 'a', to: 'b', paths: Array.from({ length: 1000 }, (_, i) => ({ path: `/p/${i}`, sessions: i })) },
      runs: Array.from({ length: 20 }, (_, i) => ({ id: `run-${i}`, status: 'done', startedAt: 'x', finishedAt: 'y', score: { display: 70 } })),
      changes: { runId: 'r', groups: Array.from({ length: 60 }, (_, i) => ({ change: 'new', issueId: `issue-${i}`, pages: 3, urls: [url(1)] })) },
    };
    expect(estimateTokens(auditView(blob, {}))).toBeLessThan(RESPONSE_TOKEN_CEILING * DEFAULT_SHARE);
    expect(estimateTokens(auditView(blob, { limit: AUDIT_PAGE_ROWS_MAX }))).toBeLessThan(RESPONSE_TOKEN_CEILING);
  });

  it('cvl_seo_audit with layouts and the shared order both on (CVL-461 S12 + S13), at its largest page', () => {
    const issues = Array.from({ length: 150 }, (_, i) => ({
      issueId: `issue-id-number-${i}`, title: long(60), fix: long(600), severity: 'warning', category: 'content', scope: 'page',
      pageCount: 500 - i, affectedPercent: 20, samples: Array.from({ length: 10 }, (_, j) => url(j)), evidence: { [url(0)]: long(120) },
      impactClass: ['blocks-buying', 'hides-from-search', 'technical'][i % 3], technical: i % 3 === 2,
    }));
    const pattern = '/collections/{slug}/products/a-fairly-long-product-handle-{slug}';
    const templates = { list: [{ id: 't', urlPattern: pattern, pages: 500, examples: [url(1)],
      templateIssues: issues.map((i) => ({ issueId: i.issueId, pages: i.pageCount })) }] };
    const pages = Array.from({ length: 500 }, (_, i) => ({ url: url(i), statusCode: 200, title: long(70), description: long(160), h1: long(60), wordCount: 900, issueCount: 12 }));
    const run = { id: 'r', taskId: 't', status: 'done', provider: 'spider', source: 'app', summary: { contract: 'native-1', documents: 480, rows: 500, issues, templates, score: { overall: { display: 70 } } }, pages };
    const blob = {
      siteUrl: 'https://example.com', latest: run, siteLatest: null, measured: null, previous: null, layoutItems: true, sharedOrder: true,
      pixel: { from: 'a', to: 'b', paths: Array.from({ length: 1000 }, (_, i) => ({ path: `/p/${i}`, sessions: i })) },
      runs: Array.from({ length: 20 }, (_, i) => ({ id: `run-${i}`, status: 'done', startedAt: 'x', finishedAt: 'y', score: { display: 70 } })),
      changes: { runId: 'r', groups: Array.from({ length: 60 }, (_, i) => ({ change: 'new', issueId: `issue-${i}`, pages: 3, urls: [url(1)] })) },
    };
    expect(estimateTokens(auditView(blob, {}))).toBeLessThan(RESPONSE_TOKEN_CEILING * DEFAULT_SHARE);
    expect(estimateTokens(auditView(blob, { limit: AUDIT_PAGE_ROWS_MAX }))).toBeLessThan(RESPONSE_TOKEN_CEILING);
  });

  it('cvl_seo_audit with every finding staked (CVL-461 S14, seo_stake_rank), at its largest page', () => {
    const stake = { googleViews: 123456, googleClicks: 12345, visits: 123456, enquiries: 1234, pagesCounted: 10, pagesComplete: false };
    const issues = Array.from({ length: 150 }, (_, i) => ({
      issueId: `issue-id-number-${i}`, title: long(60), fix: long(600), severity: 'warning', category: 'content', scope: 'page',
      pageCount: 500 - i, affectedPercent: 20, samples: Array.from({ length: 10 }, (_, j) => url(j)), evidence: { [url(0)]: long(120) }, stake,
    }));
    const pages = Array.from({ length: 500 }, (_, i) => ({ url: url(i), statusCode: 200, title: long(70), description: long(160), h1: long(60), wordCount: 900, issueCount: 12 }));
    const run = { id: 'r', taskId: 't', status: 'done', provider: 'spider', source: 'app', summary: { contract: 'native-1', documents: 480, rows: 500, issues, score: { overall: { display: 70 } } }, pages };
    const blob = {
      siteUrl: 'https://example.com', latest: run, siteLatest: null, measured: null, previous: null, sharedOrder: true,
      stakeWindow: { google: { from: '2026-09-24', to: '2026-10-21' }, tracker: { from: '2026-09-25', to: '2026-10-22' }, days: 28, atLeast: true },
      pixel: { from: 'a', to: 'b', paths: Array.from({ length: 1000 }, (_, i) => ({ path: `/p/${i}`, sessions: i })) },
      runs: Array.from({ length: 20 }, (_, i) => ({ id: `run-${i}`, status: 'done', startedAt: 'x', finishedAt: 'y', score: { display: 70 } })),
      changes: { runId: 'r', groups: Array.from({ length: 60 }, (_, i) => ({ change: 'new', issueId: `issue-${i}`, pages: 3, urls: [url(1)] })) },
    };
    expect(estimateTokens(auditView(blob, {}))).toBeLessThan(RESPONSE_TOKEN_CEILING * DEFAULT_SHARE);
    expect(estimateTokens(auditView(blob, { limit: AUDIT_PAGE_ROWS_MAX }))).toBeLessThan(RESPONSE_TOKEN_CEILING);
  });


  it('cvl_seo_audit with layouts, the shared order and every finding staked all on (CVL-461 S12 + S13 + S14), at its largest page', () => {
    const issues = Array.from({ length: 150 }, (_, i) => ({
      issueId: `issue-id-number-${i}`, title: long(60), fix: long(600), severity: 'warning', category: 'content', scope: 'page',
      pageCount: 500 - i, affectedPercent: 20, samples: Array.from({ length: 10 }, (_, j) => url(j)), evidence: { [url(0)]: long(120) },
      impactClass: ['blocks-buying', 'hides-from-search', 'technical'][i % 3], technical: i % 3 === 2,
      stake: { googleViews: 123456, googleClicks: 12345, visits: 123456, enquiries: 1234, pagesCounted: 10, pagesComplete: false },
    }));
    const pattern = '/collections/{slug}/products/a-fairly-long-product-handle-{slug}';
    const templates = { list: [{ id: 't', urlPattern: pattern, pages: 500, examples: [url(1)],
      templateIssues: issues.map((i) => ({ issueId: i.issueId, pages: i.pageCount })) }] };
    const pages = Array.from({ length: 500 }, (_, i) => ({ url: url(i), statusCode: 200, title: long(70), description: long(160), h1: long(60), wordCount: 900, issueCount: 12 }));
    const run = { id: 'r', taskId: 't', status: 'done', provider: 'spider', source: 'app', summary: { contract: 'native-1', documents: 480, rows: 500, issues, templates, score: { overall: { display: 70 } } }, pages };
    const blob = {
      siteUrl: 'https://example.com', latest: run, siteLatest: null, measured: null, previous: null, layoutItems: true, sharedOrder: true,
      stakeWindow: { google: { from: '2026-09-24', to: '2026-10-21' }, tracker: { from: '2026-09-25', to: '2026-10-22' }, days: 28, atLeast: true },
      pixel: { from: 'a', to: 'b', paths: Array.from({ length: 1000 }, (_, i) => ({ path: `/p/${i}`, sessions: i })) },
      runs: Array.from({ length: 20 }, (_, i) => ({ id: `run-${i}`, status: 'done', startedAt: 'x', finishedAt: 'y', score: { display: 70 } })),
      changes: { runId: 'r', groups: Array.from({ length: 60 }, (_, i) => ({ change: 'new', issueId: `issue-${i}`, pages: 3, urls: [url(1)] })) },
    };
    expect(estimateTokens(auditView(blob, {}))).toBeLessThan(RESPONSE_TOKEN_CEILING * DEFAULT_SHARE);
    expect(estimateTokens(auditView(blob, { limit: AUDIT_PAGE_ROWS_MAX }))).toBeLessThan(RESPONSE_TOKEN_CEILING);
  });

  it('cvl_seo_keywords: a full page of rows, with trend, beside the largest grid page', () => {
    const month = () => Array.from({ length: 12 }, () => ({ year: 2026, month: 1, search_volume: 1000 }));
    const grid = Array.from({ length: 1000 }, (_, i) => ({
      keyword: long(40), volume: 1000 + i, kd: 30, cpc: 1.2, intent: 'commercial', competitionLevel: 'HIGH', monthlySearches: month(),
      raw: { keyword: long(40), keyword_info: { monthly_searches: month(), categories: Array.from({ length: 20 }, (_, j) => j) }, serp_info: long(400) },
    }));
    const discovery = [{ source: 'ranked', keywords: Array.from({ length: 500 }, (_, i) => ({ keyword: long(40), volume: i, url: url(i) })) }];
    const blobAt = (args: Record<string, unknown>) => keywordsBlob({ pulls: Array.from({ length: 20 }, () => ({ id: 'x', seed: 'seed words here', count: 1000 })), latest: { seed: 's', results: grid }, discovery }, args);
    const rows = Array.from({ length: ROOM_PAGE }, (_, i) => tidyKeywordRow({
      keyword: long(40), pageUrl: url(i), sources: ['crawl', 'gsc', 'search'], money: true, brand: false, tracked: true, volume: 100, difficulty: 30,
      intent: 'commercial', position: 8, gscAvgPosition: 9.1, gscImpressions: 300, gscClicks: 4, gscDate: '2026-10-01', gapQuery: null, refreshedAt: 'x',
    }, { refreshedAt: 'x', gscPulled: true }));
    const withTrend = rows.map((r) => ({ ...r, trend: month() }));
    expect(estimateTokens({ ...blobAt({}), ...roomPage({ rows, next: null }, {}) })).toBeLessThan(RESPONSE_TOKEN_CEILING * DEFAULT_SHARE);
    expect(estimateTokens({ ...blobAt({ limit: 500 }), ...roomPage({ rows, next: null }, { limit: 500 }) })).toBeLessThan(RESPONSE_TOKEN_CEILING);
    expect(estimateTokens({ ...blobAt({ limit: 500, trend: true }), ...roomPage({ rows: withTrend, next: null }, { limit: 500, trend: true }) })).toBeLessThan(RESPONSE_TOKEN_CEILING);
  });

  it('cvl_seo_competitors: the largest blob page, sightings and a full page of scored rows', () => {
    const competitors = Array.from({ length: 300 }, (_, i) => ({ domain: `rival-number-${i}.example.com`, tier: 'suggested', how_tiered: 'suggested by the keyword data', intersections: 40, avgPosition: 7.5, etv: 1234.5, labsUpdatedAt: 'x', labsReadAt: 'y', suggestedAt: 'z', promotedAt: null }));
    const sightings = Array.from({ length: 2000 }, (_, i) => ({ domain: `rival-${i}.example.com`, keyword: long(40), runDate: '2026-10-01', status: 'ranked', position: 4, depth: 100, locationCode: 2784, languageCode: 'en', device: 'mobile' }));
    const rows = slice(Array.from({ length: 200 }, (_, i) => tidyCompetitorRow({ domain: `rival-${i}.example.com`, label: 'business', score: 10, sharedMoney: 5, ofMoney: 20, top3: 2, avgPosition: 4.4, qualifies: true, state: 'auto', used: true, reason: long(80), lastSeen: 'x', dismissUntil: null })), {}, ROOM_PAGE, ROOM_PAGE);
    const at = (limit: number) => ({ ...competitorsBlob({ competitors, sightings }, { limit }), rows: rows.rows });
    expect(estimateTokens(at(25))).toBeLessThan(RESPONSE_TOKEN_CEILING * DEFAULT_SHARE);
    expect(estimateTokens(at(BLOB_ROWS_MAX))).toBeLessThan(RESPONSE_TOKEN_CEILING);
  });

  it('cvl_site_pages: the 100-row maximum page', () => {
    const pages = Array.from({ length: 100 }, (_, i) => ({ url: url(i), path: `/collections/category-${i}/products/a-fairly-long-product-handle-${i}`, status: 200, title: long(70), h1: long(60), description: long(160), words: 900, issues: 12, worst: 'warning', indexable: true, page_type: { type: 'category_listing', status: 'estimated', evidence: 'modelled' } }));
    expect(estimateTokens({ evidence: 'indexed', run_id: 'r', pages, truncated: true, next_cursor: 'x' })).toBeLessThan(RESPONSE_TOKEN_CEILING);
    expect(estimateTokens({ pages: pages.slice(0, 60) })).toBeLessThan(RESPONSE_TOKEN_CEILING * DEFAULT_SHARE);
  });

  it('cvl_page_types: the 100-row maximum page, needs-you rows with both candidates (PT18)', () => {
    const pages = Array.from({ length: 100 }, (_, i) => ({
      path: `/collections/category-${i}/products/a-fairly-long-product-handle-${i}`, url: url(i), type: null, type_name: null,
      status: 'needs_you', status_name: 'Needs you', candidates: ['category_listing', 'product'], candidate_names: ['Category pages', 'Product pages'],
      not_sorted_reason: null, set_by: 'system', views: 123456, evidence: { type: 'modelled', views: 'measured' },
    }));
    const summary = { pages: 5000, by_status: [], by_type: Array.from({ length: 16 }, () => ({ type: 'category_listing', name: 'Category pages', pages: 1, views: 1 })), view_coverage: { typed_views: 1, all_views: 2, share: 0.5 } };
    expect(estimateTokens({ evidence: 'indexed', window: {}, counts: long(300), summary, pages, total: 5000, truncated: true, next_cursor: 'x' })).toBeLessThan(RESPONSE_TOKEN_CEILING);
    expect(estimateTokens({ summary, pages: pages.slice(0, 25) })).toBeLessThan(RESPONSE_TOKEN_CEILING * DEFAULT_SHARE);
  });

  it('cvl_page_content: the longest text the crawler sends, 60 findings, and the fix catalogue', () => {
    const raw = Array.from({ length: 60 }, (_, i) => ({ id: `issue-${i}`, title: long(60), severity: 'warning', fix: long(600) }));
    const { issues, fixes } = compactIssues(raw, { checks: {} });
    const answer = { text: long(8000), headings: Array.from({ length: 80 }, () => long(60)), issues, title: long(70), description: long(160) };
    expect(estimateTokens(answer)).toBeLessThan(RESPONSE_TOKEN_CEILING * DEFAULT_SHARE);
    expect(estimateTokens({ ...answer, fix_catalog: fixes })).toBeLessThan(RESPONSE_TOKEN_CEILING);
  });

  it('cvl_seo_opportunities: a full page of 50 rows', () => {
    const rows = Array.from({ length: ROOM_PAGE }, (_, i) => tidyOpportunityRow({
      keyword: long(40), pageUrl: url(i), action: 'improve', kind: 'gap', priority: 1234.5678, dots: 5, volume: 1000, difficulty: 40, position: 12,
      impressions: 300, reason: long(120), evidenceDate: '2026-10-01', acted: null, briefId: 'b8fe4e32-048f-4610-8cb7-07fa24edc5db', briefStatus: 'ready', briefOpened: false,
    }));
    expect(estimateTokens({ rows, counts: { total: 500 } })).toBeLessThan(RESPONSE_TOKEN_CEILING * DEFAULT_SHARE);
  });

  it('cvl_crawl_status: the 200-row maximum page of light rows', () => {
    const pages = Array.from({ length: 200 }, (_, i) => ({ url: url(i), status: 200, title: long(70), words: 900, findings: 12 }));
    expect(estimateTokens({ pages, crawl_id: 'x', run_id: 'y' })).toBeLessThan(RESPONSE_TOKEN_CEILING);
  });
});
