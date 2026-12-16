// CVL-461 S14 — RANKED BY WHAT IS AT STAKE. Within an impact class, a problem on pages that earned (Google views and
// clicks from Search Console, visits and results from the tracker, 28 days) comes before the same kind on pages
// nobody visits — on the MCP audit, the room's findings list and Site audit alike (seo_stake_rank, on the shared
// order). Off, the stake is not read and nothing moves.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { auditView } from '../lib/tools/seo-audit-view';
import { STAKE_GSC_BLOB_SQL, stakeIndex, stakeOf, withStake } from '../../web/seo-stake.mjs';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createWorkspace } from '../../../packages/db/src/seed';

const SITE = 'https://example.shop';
// Four ranking problems, the one on the money page touching the fewest pages; a blocker with no activity.
const ROWS = [
  { id: 'missing-h1', pages: 300, path: '/blog/old' },
  { id: 'missing-title', pages: 2, path: '/checkout' },
  { id: 'missing-meta-description', pages: 120, path: '/about' },
  { id: 'title-too-long', pages: 80, path: '/blog/other' },
  { id: 'broken-page', pages: 1, path: '/gone' },
];
const issues = ROWS.map((r) => ({ issueId: r.id, severity: r.id === 'broken-page' ? 'critical' : 'warning', scope: 'page', pageCount: r.pages,
  samples: [`${SITE}${r.path}`], title: r.id, category: 'content',
  // The crawler's class (SPIDER_FIXFIRST_V2, flipped first): the MCP has no copy table to read one from.
  impactClass: r.id === 'broken-page' ? 'blocks-search' : 'hurts-ranking' }));
const pixel = { from: '2026-09-25', to: '2026-10-22', paths: [
  { path: '/checkout/', sessions: 40, conversions: 6 }, { path: '/about', sessions: 3, conversions: 0 },
] };
const gscRows = [
  { page: `${SITE}/checkout?utm=x`, clicks: 5, impressions: 900, to: '2026-10-21' },
  { page: 'https://www.example.shop/about', clicks: 1, impressions: 50, to: '2026-10-21' },
  { page: 'https://other.site/checkout', clicks: 999, impressions: 99999, to: '2026-10-21' },
];
const blob = (shared: boolean) => ({
  siteUrl: SITE, pixel,
  latest: { id: 'r', taskId: 't', status: 'done', provider: 'spider', source: 'app', summary: { contract: 'native-1', documents: 500, rows: 500, issues, run: { startUrl: `${SITE}/` } }, pages: [] },
  siteLatest: null, measured: null, previous: null, ...(shared ? { sharedOrder: true } : {}),
});
type Found = Array<{ id: string; stake?: Record<string, unknown> }>;

describe('the stake of a finding', () => {
  it('sums its pages by path: the site\'s own Search Console rows (www or not, query dropped) and the tracker', () => {
    const index = stakeIndex(gscRows, pixel, SITE);
    expect(stakeOf(issues[1], index)).toEqual({ googleViews: 900, googleClicks: 5, visits: 40, enquiries: 6, pagesCounted: 1, pagesComplete: false });
    expect(stakeOf(issues[2], index)).toMatchObject({ googleViews: 50, googleClicks: 1, visits: 3, enquiries: 0 });
    expect(stakeOf(issues[0], index)).toMatchObject({ googleViews: 0, visits: 0 });
    expect(index.window).toEqual({ google: { from: '2026-09-24', to: '2026-10-21' }, tracker: { from: '2026-09-25', to: '2026-10-22' } });
  });
  it('no Search Console page rows, or rows only for another host: Google views are not measured (null), never 0', () => {
    expect(stakeOf(issues[1], stakeIndex([], pixel, SITE))).toMatchObject({ googleViews: null, googleClicks: null, visits: 40 });
    const other = stakeIndex([gscRows[2]!], pixel, SITE);
    expect(stakeOf(issues[1], other)).toMatchObject({ googleViews: null });
    expect(other.window.google).toBeNull();
  });
  it('a capture younger than 28 days says the days it holds', () => {
    expect(stakeIndex([{ ...gscRows[0]!, from: '2026-10-10' }], pixel, SITE).window.google).toEqual({ from: '2026-10-10', to: '2026-10-21' });
  });
  it('is added on a copy: the cached read is not changed', () => {
    const b = blob(true);
    const out = withStake(b, gscRows) as typeof b;
    expect((b.latest.summary.issues[0] as Record<string, unknown>).stake).toBeUndefined();
    expect((out.latest.summary.issues[0] as Record<string, unknown>).stake).toBeDefined();
  });
});

describe('ranked by stake within an impact class (seo_stake_rank on the shared order)', () => {
  const ids = (b: unknown) => (auditView(b as never, {}).findings as Found).map((f) => f.id);
  it('the MCP audit: the money page first among ranking problems; no zero-activity row above an active one', () => {
    const order = ids(withStake(blob(true), gscRows));
    expect(order[0]).toBe('broken-page'); // a blocker still first: stake ranks inside a class
    expect(order.slice(1, 3)).toEqual(['missing-title', 'missing-meta-description']);
    const active = (id: string) => ['missing-title', 'missing-meta-description'].includes(id);
    const firstIdle = order.findIndex((id) => id !== 'broken-page' && !active(id));
    expect(order.slice(firstIdle).some(active)).toBe(false);
  });
  it('the MCP names each stake number as the words say it, as a floor, with its windows', () => {
    const view = auditView(withStake(blob(true), gscRows) as never, {});
    expect((view.findings as Found).find((f) => f.id === 'missing-title')?.stake).toEqual(
      { google_views: 900, google_clicks: 5, visits: 40, enquiries: 6, pages_counted: 1 });
    expect(view.stake_window).toMatchObject({ google: { from: '2026-09-24', to: '2026-10-21' }, days: 28, at_least: true, evidence: 'measured' });
  });
  it('every stake number in the owner\'s sentence passes cvl_check_claim, and a wrong one does not', async () => {
    const at = '../../../.archive/web/lib/mcp/check-claim.ts';
    const { checkClaim } = (await import(/* @vite-ignore */ at)) as { checkClaim: (s: string, r: unknown[]) => { ok?: boolean; verdict?: string } };
    const view = auditView(withStake(blob(true), gscRows) as never, {});
    const receipts = [{ id: 'r1', figures: view, query: {} }];
    expect(checkClaim('On pages that got 900 Google views and 6 enquiries in 28 days.', receipts)).toEqual({ ok: true });
    expect(checkClaim('On pages that got 901 Google views and 6 enquiries in 28 days.', receipts))
      .toMatchObject({ ok: false, rule_code: 'numeral_unsupported', offending_span: '901' });
  });
  it('the room\'s findings list and Site audit put the same finding first among ranking problems', async () => {
    const at = '../../web/src/dashboard/seo/audit-native.js';
    const { nativeFindings } = (await import(/* @vite-ignore */ at)) as { nativeFindings: (s: unknown, o?: object) => { findings: Array<{ id: string }> } };
    const staked = withStake(blob(true), gscRows) as ReturnType<typeof blob>;
    const room = nativeFindings(staked.latest.summary, { sharedOrder: true }).findings.map((f) => f.id);
    expect(room.slice(0, 3)).toEqual(['broken-page', 'missing-title', 'missing-meta-description']);
    const sa = '../../web/src/dashboard/seo/room/screens/SiteAudit.jsx';
    const ct = '../../web/src/dashboard/seo/copy-table.js';
    const { IssueList } = (await import(/* @vite-ignore */ sa)) as { IssueList: unknown };
    const { issueTitle } = (await import(/* @vite-ignore */ ct)) as { issueTitle: (i: unknown) => string };
    const html = renderToStaticMarkup(createElement(IssueList as never, { issues: staked.latest.summary.issues, onOpen: () => {}, sharedOrder: true } as never))
      .replace(/<[^>]*>/g, ' ');
    const warnings = issues.filter((i) => i.severity === 'warning').map((i) => [i.issueId, html.indexOf(issueTitle(i))] as const)
      .sort((a, b) => a[1] - b[1]).map(([id]) => id);
    expect(warnings.slice(0, 2)).toEqual(['missing-title', 'missing-meta-description']);
  });
  // Orchestrator review: a finding with no stake beside ones with stake must not make the order depend on the input's order.
  it('the order is the same whatever order the findings come in (a stake on some, none on others)', async () => {
    const { compareFixFirst } = await import('../../../packages/db/src/fix-first-order');
    const item = (id: string, enquiries: number | null) => ({ id, severity: 'warning', impactClass: 'hygiene', pageCount: 5,
      ...(enquiries === null ? {} : { stake: { googleViews: 0, googleClicks: 0, visits: 0, enquiries } }) });
    const set = [item('a-five', 5), item('b-none', null), item('c-one', 1), item('d-none', null), item('e-three', 3)];
    const want = [...set].sort(compareFixFirst).map((i) => i.id);
    for (let k = 0; k < 20; k++) {
      const shuffled = [...set].sort(() => Math.random() - 0.5);
      expect(shuffled.sort(compareFixFirst).map((i) => i.id)).toEqual(want);
    }
    expect(want).toEqual(['a-five', 'e-three', 'c-one', 'b-none', 'd-none']);
  });
  it('OFF (no stake on the read): the shared order alone, most pages first within a class', () => {
    const order = ids(blob(true));
    expect(order.slice(1, 3)).toEqual(['missing-h1', 'missing-meta-description']);
    expect((auditView(blob(true) as never, {}).findings as Found).every((f) => !('stake' in f))).toBe(true);
  });
});

describe('the Search Console read itself, on Postgres (pglite with the migrations)', () => {
  it('28 days ending on the newest day, starting at the first stored one; web only; the query string dropped', async () => {
    const db = await ConvertlyftDb.openInMemory();
    try {
      const d = db.rawDriver();
      const created: any = await createWorkspace(d, 's14-stake');
      const ws = created.workspace_id ?? created.id;
      const row = (day: string, page: string, clicks: number, impressions: number, type = 'web') => d.exec(
        `insert into gsc_page_day (workspace_id, site_url, search_type, day, page, clicks, impressions, ctr, position, fetched_by_sha)
         values ($1, 'sc-domain:example.shop', $2, $3, $4, $5, $6, 0, 1, 'test')`, [ws, type, day, page, clicks, impressions]);
      await row('2026-08-01', `${SITE}/checkout`, 99, 999);            // outside the 28 days
      await row('2026-10-10', `${SITE}/checkout?q=1`, 2, 400);
      await row('2026-10-21', `${SITE}/checkout`, 3, 500);
      await row('2026-10-21', `${SITE}/checkout`, 50, 5000, 'image');  // not web
      const rows = (await d.query<{ blob: Array<Record<string, unknown>> }>(STAKE_GSC_BLOB_SQL, [ws]))[0]?.blob;
      expect(rows).toEqual([{ page: `${SITE}/checkout`, clicks: 5, impressions: 900, from: '2026-10-10', to: '2026-10-21' }]);
      const none = (await d.query<{ blob: unknown[] }>(STAKE_GSC_BLOB_SQL, ['00000000-0000-0000-0000-000000000000']))[0]?.blob;
      expect(none).toEqual([]);
    } finally { await db.close(); }
  });
});
