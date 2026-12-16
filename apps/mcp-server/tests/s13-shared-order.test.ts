// CVL-461 S13 — ONE FIX-FIRST ORDER ON EVERY SCREEN, a contract test. One crawl's findings — a technical critical on
// 50 pages, a tidy-up on 400, a blocker on 1, two ranking problems — read through every surface that lists them: the
// room's findings list (nativeFindings), the MCP audit (auditView), the free-scan readout (scanResult) and What to do
// (orderCrawlProblems). With seo_shared_order on they agree on the top 3, and no technical check sits above another
// kind; off, each keeps its old order.
import { describe, expect, it } from 'vitest';
import { auditView } from '../lib/tools/seo-audit-view';
import { scanResult } from '../../../packages/db/src/public-scan-readout';
import { orderCrawlProblems, type CrawlProblem } from '../../../packages/db/src/insight/crawl-problems';
import { compareFixFirst, fixFirstSort, isTechnicalItem } from '../../../packages/db/src/fix-first-order';
import { crawlPlace } from '../../../packages/db/src/todo-groups';

// [removed when published: a note that named a real site or a private business detail]
const ROWS = [
  { id: 'canonical-is-relative', severity: 'warning', pages: 400, impactClass: 'tidy-up', technical: false },
  { id: 'missing-doctype', severity: 'critical', pages: 50, impactClass: 'tidy-up', technical: true },
  { id: 'missing-title', severity: 'warning', pages: 3, impactClass: 'hurts-ranking', technical: false },
  { id: 'broken-page', severity: 'critical', pages: 1, impactClass: 'blocks-search', technical: false },
  { id: 'missing-h1', severity: 'warning', pages: 20, impactClass: 'hurts-ranking', technical: false },
  { id: 'redirect-chain', severity: 'warning', pages: 30, impactClass: 'tidy-up', technical: false },
];
const TOP3 = ['broken-page', 'missing-h1', 'missing-title'];
const sample = (id: string) => `https://example.shop/${id}`;
const issues = ROWS.map((r) => ({
  issueId: r.id, severity: r.severity, scope: 'page', pageCount: r.pages, samples: [sample(r.id)],
  impactClass: r.impactClass, technical: r.technical, title: r.id, category: 'content',
}));
const summary = { contract: 'native-1', documents: 500, rows: 500, issues, run: { startUrl: 'https://example.shop/' } };
const blob = (sharedOrder: boolean) => ({
  siteUrl: 'https://example.shop',
  latest: { id: 'r', taskId: 't', status: 'done', provider: 'spider', source: 'app', summary, pages: [] },
  siteLatest: null, measured: null, previous: null, ...(sharedOrder ? { sharedOrder: true } : {}),
});
const mcpOrder = (on: boolean) => (auditView(blob(on), {}).findings as Array<{ id: string }>).map((f) => f.id);
const scan = (on: boolean) => scanResult('run-1234abcd', {
  summary: { runId: 'run-1234abcd', topIssues: ROWS.map((r) => ({ id: r.id, title: r.id, severity: r.severity, pageCount: r.pages, samples: [sample(r.id)], scope: 'page', impactClass: r.impactClass, technical: r.technical })), score: null } as never,
  open: null,
}, { target: 'https://example.shop/', cached: false, scannedAt: null }, 'https://convertlyft.example', { sharedOrder: on }).payload.top_issues.map((t) => t.id);
const problems = ROWS.map((r) => ({
  id: r.id, title: r.id, why: null, fix: null, severity: r.severity, checkKind: 'fact', writable: false, pageCount: r.pages,
  pages: [sample(r.id)], pagesComplete: true, setAside: 0, sessions: 0, conversions: 0, unmeasuredPages: 0,
  impactClass: ({ 'blocks-search': 'blocks-search-visibility', 'hurts-ranking': 'hurts-ranking-ctr-or-agent-use', 'tidy-up': 'hygiene' } as const)[r.impactClass],
})) as CrawlProblem[];

// A plain-JS room module with no declarations; the MCP project does not type-check JavaScript, so it is loaded by name.
type Findings = (summary: unknown, opts?: { sharedOrder?: boolean }) => { findings: Array<{ id: string }> };
const roomModule = async () => {
  const at = '../../web/src/dashboard/seo/audit-native.js';
  return (await import(/* @vite-ignore */ at)) as { nativeFindings: Findings };
};

describe('one fix-first order (seo_shared_order ON)', () => {
  it('the findings list, the MCP audit, the free scan and What to do agree on the top 3', async () => {
    const { nativeFindings } = await roomModule();
    const room = nativeFindings(summary, { sharedOrder: true }).findings.map((f) => f.id);
    expect(room.slice(0, 3)).toEqual(TOP3);
    expect(mcpOrder(true).slice(0, 3)).toEqual(TOP3);
    expect(scan(true)).toEqual(TOP3);
    expect(orderCrawlProblems(problems).slice(0, 3).map((p) => p.id)).toEqual(TOP3);
  });
  it('no technical check above another kind, and no tidy-up in the top 3 while a non-technical problem is left', async () => {
    const { nativeFindings } = await roomModule();
    for (const order of [mcpOrder(true), nativeFindings(summary, { sharedOrder: true }).findings.map((f) => f.id)]) {
      const tech = order.map((id) => ROWS.find((r) => r.id === id)!.technical);
      expect(tech.indexOf(true)).toBe(tech.length - 1);
      expect(order.slice(0, 3).some((id) => ROWS.find((r) => r.id === id)!.impactClass === 'tidy-up')).toBe(false);
    }
  });
  it('a crawl without the crawler\'s keys still puts technical checks last (crawlPlace)', () => {
    const bare = ROWS.map((r) => ({ id: r.id, severity: r.severity, pageCount: r.pages }));
    const order = [...bare].sort(compareFixFirst).map((r) => r.id);
    expect(order.at(-1)).toBe('missing-doctype');
    expect(isTechnicalItem({ id: 'missing-doctype' })).toBe(true);
  });
});

describe('an unlabelled field on a checkout page is not technical anywhere, whatever the crawler says', () => {
  it('the room\'s keys and What to do order it the same way (accessibility ids are noise on the room lists today)', () => {
    const formRow = { issueId: 'a11y-inputs-without-labels', severity: 'warning', scope: 'page', pageCount: 2,
      samples: ['https://example.shop/checkout'], impactClass: 'tidy-up', technical: true, title: 'x', category: 'accessibility' };
    expect(isTechnicalItem({ id: formRow.issueId, pages: formRow.samples })).toBe(false);
    expect(isTechnicalItem({ id: formRow.issueId, pages: ['https://example.shop/blog'] })).toBe(true);
    // The room's surfaces sort through fixFirstSort with the crawler's row as keys (its `technical: true` included).
    const roomKeys = (i: typeof formRow | (typeof issues)[number]) => ({ ...i, id: i.issueId, pages: i.samples });
    const mcp = fixFirstSort([...issues, formRow], roomKeys as never).map((i) => i.issueId);
    const wtd = orderCrawlProblems([...problems, { ...problems[0]!, id: formRow.issueId, severity: 'warning', pageCount: 2,
      pages: formRow.samples, impactClass: 'hygiene' }]).map((p) => p.id);
    // Not technical, a tidy-up: after every non-tidy-up, before the technical check — on both paths alike.
    for (const order of [mcp, wtd]) {
      expect(order.indexOf('a11y-inputs-without-labels')).toBeLessThan(order.indexOf('missing-doctype'));
      expect(order.indexOf('a11y-inputs-without-labels')).toBeGreaterThan(order.indexOf('missing-title'));
    }
  });
});

describe('the free scan names its first fix from the shared order', () => {
  it('ON: the first priced finding of the order; OFF: the most points', () => {
    const line = (issueId: string, points: number) => ({ issueId, title: issueId, pillarLabel: 'Reach', severity: 'warning', inOverall: true,
      pointsDisplay: String(points), pillarPointsDisplay: '1', deductionDisplay: '1', pillar: 'reach', siteLevel: false, pagesAffected: 3, pagesMeasured: 10,
      impactClass: ROWS.find((r) => r.id === issueId)!.impactClass });
    const s = { runId: 'run-1234abcd', topIssues: [], score: { overall: { state: 'scored', value: 70, display: '70' }, pillars: [],
      fixFirst: [line('canonical-is-relative', 9), line('missing-title', 1)] } };
    const first = (on: boolean) => scanResult('run-1234abcd', { summary: s as never, open: null },
      { target: 'https://example.shop/', cached: false, scannedAt: null }, 'https://convertlyft.example', { sharedOrder: on }).payload.first_fix;
    expect(JSON.stringify(first(false))).toContain('canonical-is-relative');
    expect(JSON.stringify(first(true))).toContain('missing-title');
    // The top 3 may hold no priced finding; the first fix is still the shared order's, never the points'.
    const unpriced = { ...s, topIssues: ['broken-page', 'missing-h1', 'redirect-chain'].map((id) => ({ id, title: id, severity: 'critical', pageCount: 9, scope: 'page', impactClass: 'blocks-search' })) };
    const firstOf = scanResult('run-1234abcd', { summary: unpriced as never, open: null },
      { target: 'https://example.shop/', cached: false, scannedAt: null }, 'https://convertlyft.example', { sharedOrder: true }).payload.first_fix;
    expect(JSON.stringify(firstOf)).toContain('missing-title');
  });
});

// Orchestrator review: until the crawler sends classes (SPIDER_FIXFIRST_V2 off), every reader takes the copy table's,
// as the room does, so the room, the MCP audit and the free scan still agree.
describe('no class from the crawler: the room, the MCP audit and the free scan agree', () => {
  const ROWS = [
    { id: 'canonical-is-relative', severity: 'warning', pages: 400 },
    { id: 'missing-title', severity: 'warning', pages: 3 },
    { id: 'broken-page', severity: 'critical', pages: 1 },
    { id: 'missing-h1', severity: 'warning', pages: 20 },
    { id: 'redirect-chain', severity: 'critical', pages: 30 },
    { id: 'missing-meta-description', severity: 'critical', pages: 30 },
  ];
  const issues = ROWS.map((r) => ({ issueId: r.id, severity: r.severity, scope: 'page', pageCount: r.pages, samples: [`https://e.shop/${r.id}`], title: r.id, category: 'content' }));
  const summary = { contract: 'native-1', documents: 500, rows: 500, issues, run: { startUrl: 'https://e.shop/' } };
  const blob = { siteUrl: 'https://e.shop', latest: { id: 'r', taskId: 't', status: 'done', provider: 'spider', source: 'app', summary, pages: [] }, siteLatest: null, measured: null, previous: null, sharedOrder: true };
  it('the same order on all three', async () => {
    const { nativeFindings } = (await import(/* @vite-ignore */ new URL('../../web/src/dashboard/seo/audit-native.js', import.meta.url).href)) as any;
    const room = (nativeFindings(summary, { sharedOrder: true }).findings as Array<{ id: string }>).map((f) => f.id);
    const mcp = (auditView(blob as never, {}).findings as Array<{ id: string }>).map((f) => f.id);
    const scan = scanResult('run-1234abcd', { summary: { runId: 'run-1234abcd', topIssues: ROWS.map((r) => ({ id: r.id, title: r.id, severity: r.severity, pageCount: r.pages, samples: [], scope: 'page' })), score: null } as never, open: null },
      { target: 'https://e.shop/', cached: false, scannedAt: null }, 'https://x', { sharedOrder: true }).payload.top_issues.map((t) => t.id);
    expect(mcp).toEqual(room);
    expect(scan).toEqual(room.slice(0, scan.length));
  });
});

describe('the crawler\'s class is read only under the shared order', () => {
  it('Site audit: off, the copy table\'s class; on, the crawler\'s', async () => {
    const { nativeFindings } = (await import(/* @vite-ignore */ new URL('../../web/src/dashboard/seo/audit-native.js', import.meta.url).href)) as any;
    const { copyImpactClass } = await import('../../../packages/db/src/impact-classes');
    const summary = { contract: 'native-1', documents: 10, rows: 10, run: { startUrl: 'https://e.shop/' },
      issues: [{ issueId: 'missing-title', severity: 'warning', scope: 'page', pageCount: 2, samples: ['https://e.shop/a'], impactClass: 'tidy-up' }] };
    const cls = (on: boolean) => (nativeFindings(summary, { sharedOrder: on }).findings as Array<{ impactClass: string | null }>)[0]!.impactClass;
    expect(cls(false)).toBe(copyImpactClass('missing-title'));
    expect(cls(true)).toBe('hygiene');
  });
});

describe('OFF: each surface as before', () => {
  it('the MCP audit and the free scan: severity, then pages', () => {
    expect(mcpOrder(false).slice(0, 3)).toEqual(['missing-doctype', 'broken-page', 'canonical-is-relative']);
    expect(scan(false)).toEqual(['missing-doctype', 'broken-page', 'canonical-is-relative']);
  });
  it('the findings list: impact class, severity, pages', async () => {
    const { nativeFindings } = await roomModule();
    const off = nativeFindings(summary).findings.map((f) => f.id);
    // Impact class, severity, pages, id: the technical critical is not last.
    expect(off).toEqual(['broken-page', 'missing-h1', 'missing-title', 'missing-doctype', 'canonical-is-relative', 'redirect-chain']);
  });
  it('What to do is unchanged: the comparator it had, key for key', () => {
    const DAMAGE: Record<string, number> = { 'blocks-search-visibility': 0, 'hurts-ranking-ctr-or-agent-use': 1, hygiene: 2 };
    const SEV: Record<string, number> = { critical: 0, warning: 1, info: 2 };
    const old = (a: CrawlProblem, b: CrawlProblem) =>
      Number(crawlPlace(a.id, a.pages).technical) - Number(crawlPlace(b.id, b.pages).technical)
      || (DAMAGE[a.impactClass ?? ''] ?? 3) - (DAMAGE[b.impactClass ?? ''] ?? 3)
      || (SEV[a.severity] ?? 3) - (SEV[b.severity] ?? 3) || b.pageCount - a.pageCount || a.id.localeCompare(b.id);
    let seed = 7;
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let k = 0; k < 20; k++) {
      const shuffled = [...problems];
      for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!]; }
      expect(orderCrawlProblems(shuffled).map((p) => p.id)).toEqual([...problems].sort(old).map((p) => p.id));
    }
  });
});
