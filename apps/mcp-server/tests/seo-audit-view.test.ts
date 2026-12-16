import { describe, expect, it } from 'vitest';
import { auditView, AUDIT_TOP_PAGES, runMeta } from '../lib/tools/seo-audit-view';
import { seoAudit } from '../lib/tools/seo';

/**
 * Backlog 1 — `cvl_seo_audit` was 43.6k tokens, ~38.8k of it not removable
 * with `fields`. The default answer is now a summary; this suite holds it
 * well under the door's 25k-token ceiling at the size a large crawl reaches.
 */

const FIX = 'Shorten to 50–60 characters. Google truncates on rendered width, not on characters — anything past about 561px is cut. '.repeat(4);
const tokens = (v: unknown) => Math.ceil(JSON.stringify(v).length / 4);

function bigBlob(): Record<string, unknown> {
  const severities = ['critical', 'warning', 'info'];
  const issues = Array.from({ length: 90 }, (_, i) => ({
    issueId: `issue-${i}`, runId: 'run-big', url: `https://example.shop/p${i}`, title: `Finding number ${i}`, fix: FIX,
    severity: severities[i % 3], category: 'content', scope: 'page', pageCount: 100 - i, affectedPercent: 12.5,
    samples: Array.from({ length: 10 }, (_, j) => `https://example.shop/sample/${i}/${j}`),
    evidence: { [`https://example.shop/sample/${i}/0`]: 'the value we stored for this page' },
  }));
  const pages = Array.from({ length: 500 }, (_, i) => ({ url: `https://example.shop/page/${i}`, statusCode: 200, title: `Page ${i} of the shop`, wordCount: 300 + i, checks: { a: true, b: false } }));
  const run = (id: string, extra: Record<string, unknown> = {}) => ({
    id, taskId: `task-${id}`, status: 'done', provider: 'spider', source: 'app', costUsd: 0, rowsOnCrawler: false,
    startedAt: '2026-10-01T10:00:00Z', finishedAt: '2026-10-01T10:05:00Z',
    summary: { contract: 'native-1', documents: 480, rows: 500, rowsStored: 500, issues, score: { overall: { display: 71 } } },
    pages, ...extra,
  });
  return {
    siteUrl: 'https://example.shop',
    latest: run('r-new', { factsPending: false }),
    siteLatest: null,
    measured: null,
    previous: { id: 'r-old', status: 'done', pages: pages.map((p) => ({ url: p.url })), provider: 'spider', startedAt: '2026-09-01T00:00:00Z', finishedAt: '2026-09-01T00:04:00Z' },
    pixel: {
      from: '2026-09-12', to: '2026-10-09',
      paths: Array.from({ length: 400 }, (_, i) => ({ path: `/page/${i}`, sessions: i, organicSessions: 1, conversions: 0, organicConversions: 0, crashes: 0, engagedMsAvg: 1000 })),
    },
    runs: Array.from({ length: 20 }, (_, i) => ({ id: `run-${i}`, status: 'done', costUsd: 0, startedAt: '2026-09-01', finishedAt: '2026-09-01', score: { display: 70, basis: 'v3' } })),
    changes: { runId: 'r-new', startedAt: '2026-10-01', answer: { compared: true }, base: { id: 'r-old' }, groups: [{ change: 'new', issueId: 'issue-1', pages: 3, urls: ['https://example.shop/a'] }] },
  };
}

describe('cvl_seo_audit summary (backlog 1)', () => {
  it('a 500-page, 90-finding crawl answers far under the 25k ceiling by default', () => {
    const blob = bigBlob();
    expect(tokens(blob)).toBeGreaterThan(25_000);
    const view = auditView(blob, {});
    expect(tokens(view)).toBeLessThan(8_000);
    expect(view).not.toHaveProperty('pages');
    expect(view).not.toHaveProperty('latest');
    expect(view).not.toHaveProperty('siteLatest');
  });

  it('says the run, counts findings by severity from the crawler’s own page counts, and lists the busiest pages', () => {
    const view = auditView(bigBlob(), {}) as Record<string, any>;
    expect(view.run).toMatchObject({ id: 'r-new', run_id: 'task-r-new', status: 'done', pages_crawled: 480, rows_stored: 500, score: 71 });
    expect(view.counts.findings).toBe(90);
    expect(view.counts.by_severity.critical.findings).toBe(30);
    // pageCount 100, 97, … 13 for i = 0, 3, … 87
    expect(view.counts.by_severity.critical.page_hits).toBe(Array.from({ length: 30 }, (_, k) => 100 - 3 * k).reduce((a, b) => a + b, 0));
    expect(view.findings[0]).toEqual({ id: 'issue-0', title: 'Finding number 0', severity: 'critical', pages: 100, scope: 'page', lane: 'developer', writable: false,
      sample_paths: ['/sample/0/0', '/sample/0/1', '/sample/0/2'] });
    // CVL-461 S25: a crawl with no real-page measures carries no how_sure and no not_measured.
    expect(view).not.toHaveProperty('not_measured');
    expect(view.findings[0]).not.toHaveProperty('fix');
    expect(view.top_pages.pages).toHaveLength(AUDIT_TOP_PAGES);
    expect(view.top_pages.pages[0]).toMatchObject({ path: '/page/399', sessions: 399 });
    expect(view.top_pages.window).toEqual({ from: '2026-09-12', to: '2026-10-09' });
    expect(view.previous_run).toEqual({ id: 'r-old', status: 'done', started_at: '2026-09-01T00:00:00Z', finished_at: '2026-09-01T00:04:00Z' });
    expect(view.changes.groups).toEqual([{ change: 'new', issue_id: 'issue-1', pages: 3 }]);
  });

  it('serves one finding in full with `issue`, fix text and sample pages', () => {
    const view = auditView(bigBlob(), { issue: 'issue-4' }) as Record<string, any>;
    expect(view.issue).toMatchObject({ id: 'issue-4', fix: FIX, pages: 96, affected_percent: 12.5 });
    expect(view.issue.sample_pages).toHaveLength(10);
    const none = auditView(bigBlob(), { issue: 'nope' }) as Record<string, any>;
    expect(none.issue).toBeNull();
    expect(none.issue_note).toMatch(/No issue nope/);
  });

  it('pages the rows with limit and next_cursor', () => {
    const first = auditView(bigBlob(), { limit: 2 }) as Record<string, any>;
    expect(first.pages.map((p: { url: string }) => p.url)).toEqual(['https://example.shop/page/0', 'https://example.shop/page/1']);
    expect(first.truncated).toBe(true);
    const second = auditView(bigBlob(), { limit: 2, cursor: first.next_cursor }) as Record<string, any>;
    expect(second.pages[0].url).toBe('https://example.shop/page/2');
    expect(tokens(auditView(bigBlob(), { limit: 100 }))).toBeLessThan(25_000);
  });

  it('a crawl whose rows stay on the crawler points at cvl_site_pages for rows', () => {
    const blob = bigBlob();
    (blob.latest as Record<string, unknown>).pages = null;
    (blob.latest as Record<string, unknown>).rowsOnCrawler = true;
    const view = auditView(blob, { limit: 10 }) as Record<string, any>;
    expect(view.pages).toEqual([]);
    expect(view.pages_note).toMatch(/cvl_site_pages/);
    expect(view.run.rows_on_crawler).toBe(true);
  });

  it('a site with no crawl is an empty reading, not an error', () => {
    const view = auditView({ siteUrl: null, latest: null, pixel: { from: 'a', to: 'b', paths: [] }, runs: [], changes: null }, {}) as Record<string, any>;
    expect(view.run).toBeNull();
    expect(view.findings).toEqual([]);
    expect(view.counts).toBeNull();
  });

  it('the tool runs the stored read and answers the summary', async () => {
    const db = { query: async () => [{ blob: bigBlob() }] };
    const out = (await seoAudit.run({ db, workspaceId: 'ws-1' } as never, {})) as Record<string, any>;
    expect(out.evidence).toBe('indexed');
    expect(out.run.run_id).toBe('task-r-new');
  });
});

// CVL-388 S3: the latest full crawl, in lanes, with the re-check applied and the noise off.
describe('CVL-388 S3: cvl_seo_audit reads the latest full crawl, in lanes', () => {
  it('a newer re-check never replaces the full crawl; findings carry a lane; noise is off', async () => {
    const { auditView } = await import('../lib/tools/seo-audit-view');
    const full = { id: 'full', status: 'done', source: 'app', summary: { documents: 3, run: { startUrl: 'https://s.example/' }, issues: [
      { issueId: 'missing-h1', title: 'Missing H1', severity: 'warning', scope: 'page', pageCount: 2, samples: ['https://s.example/a', 'https://s.example/b'] },
      { issueId: 'canonicalised', title: 'Canonicalised', severity: 'notice', scope: 'page', pageCount: 1, samples: ['https://s.example/c'] },
      { issueId: 'render-blocking-resources', title: 'Render-blocking', severity: 'warning', scope: 'page', pageCount: 3, samples: [] },
    ] } };
    const recheck = { id: 'list', status: 'done', source: 'list', finishedAt: '2026-10-16T00:00:00Z', summary: { documents: 1, run: { config: { listUrls: ['https://s.example/a'] } }, issues: [] } };
    const view: any = auditView({ latest: recheck, full }, {});
    expect(view.findings_from).toBe('full');
    expect(view.full_run?.id).toBe('full');
    expect(view.findings.map((f: any) => [f.id, f.lane, f.pages])).toEqual([['missing-h1', 'you_fix', 1], ['canonicalised', 'not_a_problem', 1]]);
    expect(view.lanes).toEqual({ you_fix: { issues: 1, page_hits: 1 }, developer: { issues: 0, page_hits: 0 }, not_a_problem: { issues: 1, page_hits: 1 } });
  });
});

describe('CVL-461 S32: cvl_seo_audit carries the duplicate fixes', () => {
  it('a run that kept them says each as addresses + main; a run that did not carries no key', () => {
    const blob = bigBlob() as Record<string, any>;
    expect(auditView(blob, {}).run).not.toHaveProperty('duplicate_fixes');
    blob.latest.summary.duplicates = { fixes: [
      { members: ['https://example.shop/p?a=1', 'https://example.shop/p?a=2'], more: 0, main: 'https://example.shop/p', by: 'address' },
      { members: ['https://example.shop/x', 'https://example.shop/y'], more: 3, main: null, by: 'reader' },
    ], total: 2 };
    expect((auditView(blob, {}) as Record<string, any>).run.duplicate_fixes).toEqual([
      { addresses: ['https://example.shop/p?a=1', 'https://example.shop/p?a=2'], more: 0, main: 'https://example.shop/p', settled_by: 'addresses' },
      { addresses: ['https://example.shop/x', 'https://example.shop/y'], more: 3, main: null, settled_by: 'page_reader' },
    ]);
  });
});

describe('cvl_seo_audit names a few pages per finding (CVL-463 #15)', () => {
  it('the first 10 findings carry up to 3 sample paths from the stored samples; the rest are one issue read away', () => {
    const view = auditView(bigBlob(), {}) as Record<string, any>;
    const [first] = view.findings;
    expect(first.sample_paths).toEqual([`/sample/${first.id.slice('issue-'.length)}/0`, `/sample/${first.id.slice('issue-'.length)}/1`, `/sample/${first.id.slice('issue-'.length)}/2`]);
    expect(view.findings.slice(0, 10).every((f: any) => f.sample_paths.length === 3)).toBe(true);
    expect(view.findings.slice(10).some((f: any) => 'sample_paths' in f)).toBe(false);
    // A page of rows is near the door's ceiling already: no samples on it.
    expect((auditView(bigBlob(), { limit: 25 }) as any).findings.some((f: any) => 'sample_paths' in f)).toBe(false);
  });

  it('never names a page the count leaves out: an expected noindex or a page the owner marked Not a problem (review of #1870)', () => {
    const view = auditView(bigBlob(), {}, [], {}, { 'issue-0': ['https://example.shop/sample/0/1', 'https://example.shop/sample/0/2'] }) as Record<string, any>;
    expect(view.findings.find((f: any) => f.id === 'issue-0').sample_paths).toEqual(['/sample/0/0', '/sample/0/3', '/sample/0/4']);
  });

  it('a sample stored as a row or with a query keeps its path and query; a finding with no samples has none', () => {
    const blob = bigBlob();
    const issues = (blob.latest as any).summary.issues;
    issues[0].samples = [{ url: 'https://example.shop/a?x=1' }, 'https://example.shop/b', '/c'];
    issues[3].samples = [];
    const view = auditView(blob, {}) as Record<string, any>;
    expect(view.findings.find((f: any) => f.id === 'issue-0').sample_paths).toEqual(['/a?x=1', '/b', '/c']);
    expect(view.findings.find((f: any) => f.id === 'issue-3').sample_paths).toEqual([]);
  });
});

/**
 * CVL-770 (Q7 live, demo wording, 4 Nov): Ask said "100 — weakest: Reach 98 out of 100" because the score was only the
 * crawler's display string. A scored run also carries the number and its weakest pillar, from the crawler's own fields,
 * [removed when published: a note that named a real site or a private business detail]
 * `pillars` keyed by pillar id, no labels on them or on `overall`, and `overall.value` the RAW weighted mean, printed
 * through formatScore (Math.round) — our live run is four pillars with mean 99.5, displayed "100 — weakest: Reach 98"
 * (Ask Lead's review of #2231).
 */
describe('a scored run: the score as the crawler prints it, and its weakest pillar, from the crawler\'s fields', () => {
  const pillar = (value: number) => ({ state: 'scored', reason: null, value, display: String(value) });
  const stored = { overall: { state: 'scored', reason: null, value: 99.5, weakest: 'reach', pillarsInOverall: 4, display: '100 — weakest: Reach 98' },
    pillars: { reach: pillar(98), index: pillar(100), content: pillar(100), experience: pillar(100) } };
  it('the whole number the display shows (not the raw mean), and "Reach 98", beside the display as it was', () => {
    const run = runMeta({ id: 'r', status: 'done', summary: { documents: 43, score: stored } })!;
    expect(run).toMatchObject({ score: '100 — weakest: Reach 98', score_value: 100, score_weakest: 'Reach 98' });
    expect(String(run.score_value), 'the display\'s own head').toBe(String(run.score).split(' — ')[0]);
  });
  it('a weakest pillar of 97.6 prints as the display does (98)', () => {
    const run = runMeta({ id: 'r', status: 'done', summary: { score: { ...stored, pillars: { ...stored.pillars, reach: pillar(97.6) } } } })!;
    expect(run.score_weakest).toBe('Reach 98');
  });
  it('not scored (a list crawl\'s "Partial…"), an unknown pillar, or no such pillar stored: those fields are absent', () => {
    const partial = runMeta({ id: 'p', status: 'done', summary: { score: { overall: { state: 'partial', reason: 'list', value: null, weakest: null, display: 'Partial: a list crawl covers the pages listed, not the site' } } } })!;
    expect(['score_value' in partial, 'score_weakest' in partial, partial.score]).toEqual([false, false, 'Partial: a list crawl covers the pages listed, not the site']);
    const unknown = runMeta({ id: 'u', status: 'done', summary: { score: { ...stored, overall: { ...stored.overall, weakest: 'speed' } } } })!;
    expect([unknown.score_value, 'score_weakest' in unknown]).toEqual([100, false]);
    const missing = runMeta({ id: 'm', status: 'done', summary: { score: { ...stored, pillars: {} } } })!;
    expect([missing.score_value, 'score_weakest' in missing]).toEqual([100, false]);
  });
});
