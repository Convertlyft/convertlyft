/**
 * `cvl_seo_audit` AS A SUMMARY (backlog 1, 108).
 *
 * The stored audit blob (`SEO_AUDIT_SQL`) is the dashboard's read: up to three
 * whole crawls with their page rows, every issue's fix text and sample urls,
 * four weeks of per-path sessions, twenty past runs. Measured 2026-10-10 it
 * was 43.6k tokens with ~38.8k that `fields` could not remove. The machine
 * door now answers with the run, the findings counted by severity, and the
 * pages people land on most. Page rows come a page at a time (`limit`,
 * `cursor`); one finding's fix text and sample pages come with `issue`.
 *
 * Nothing is computed that the blob does not hold: counts are sums of the
 * crawler's own `pageCount` per issue. Keys are snake_case like every other
 * tool on the door; the dashboard keeps reading the blob itself.
 */
import { isFlagOn } from '../../../../packages/db/src/runtime-flags';
import { isFixable } from '../../../web/seo-fix-ids.mjs';
import { roomShows, roomTitle } from '../../../web/seo-room-findings.mjs';
import { slice } from './paging';
import { layoutsByIssue } from '../../../web/seo-layout-items.mjs';
import { fixFirstSort, samplePages } from '../../../../packages/db/src/fix-first-order';
import { impactClassOf } from '../../../../packages/db/src/impact-classes';
import { isNoiseCheck, laneOf } from '../../../web/seo-audit-noise.mjs';
import { NOT_MEASURED_LISTED, trustLine, trustMeasured } from '../../../web/seo-trust-line.mjs';
import { auditTruth } from '../../../web/seo-full-crawl.mjs';
import { EXPECTED_NOINDEX, issueTypesFor, pageMarks } from '../../../web/seo-audit-issue-types.mjs';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** The pages people land on most, listed by default. */
export const AUDIT_TOP_PAGES = 10;
/** Page rows when `limit` is given without a number, and the most one call returns. */
export const AUDIT_PAGE_ROWS = 25;
export const AUDIT_PAGE_ROWS_MAX = 100;
/** Distinct findings listed; a crawl rarely has more, and the counts cover every one. */
export const AUDIT_ISSUES_MAX = 120;

const SEVERITY_RANK: Record<string, number> = { critical: 0, warning: 1, info: 2 };

/** One crawl's identity and closing figures, without its pages. */
export function runMeta(run: unknown): Obj | null {
  const r = obj(run);
  if (!r) return null;
  const summary = obj(r.summary) ?? {};
  const score = obj(obj(summary.score)?.overall);
  return {
    id: r.id ?? null,
    // The spider's run id: the same `run_id` cvl_site_pages and cvl_page_content name (backlog 58).
    run_id: strOrNull(r.taskId),
    status: r.status ?? null,
    provider: r.provider ?? null,
    source: r.source ?? null,
    started_at: r.startedAt ?? null,
    finished_at: r.finishedAt ?? null,
    pages_crawled: numOrNull(summary.documents),
    rows_stored: numOrNull(summary.rowsStored ?? summary.rows),
    rows_on_crawler: r.rowsOnCrawler === true,
    ...(r.factsPending !== undefined ? { facts_pending: r.factsPending } : {}),
    score: score ? (score.display ?? null) : null,
    ...scoreParts(obj(summary.score)),
    // CVL-444 S6: what the scan took and why it stopped, as the crawler measured them; only on runs polled while
    // seo_scan_stats was on (absent otherwise, so earlier answers are unchanged).
    ...scanStatsOf(summary),
    // CVL-461 S32: each duplicate group as one fix (one page at several addresses); only on runs that kept them.
    ...duplicateFixesOfSummary(summary),
  };
}

/* [removed when published: a note that named a real site or a private business detail]
 *  score-view.js PILLAR_NAMES). The stored score carries pillar ids only. */
const PILLAR_NAMES: Readonly<Record<string, string>> = { reach: 'Reach', index: 'Index', content: 'Content', experience: 'Experience' };

/**
 * CVL-770 (Q7 live, 4 Nov): a scored run's number and its weakest pillar ("Reach 98"), from the crawler's stored RunScore
 * [removed when published: a note that named a real site or a private business detail]
 * crawler prints it, and each pillar, through formatScore (Math.round), so these are rounded as `display` is (a mean of
 * 99.5 is "100"). `pillars` is keyed by pillar id. Absent when the crawler did not score the run (a list crawl's
 * "Partial…"), or the weakest pillar is not stored or not named, so those answers are unchanged.
 */
function scoreParts(score: Obj | null): Obj {
  const overall = obj(score?.overall);
  const raw = overall?.state === 'scored' ? numOrNull(overall.value) : null;
  if (raw === null) return {};
  const code = strOrNull(overall!.weakest);
  const pillar = code ? obj(obj(score?.pillars)?.[code]) : null;
  const weakest = numOrNull(pillar?.value);
  const label = code && Object.hasOwn(PILLAR_NAMES, code) ? PILLAR_NAMES[code] : null;
  return { score_value: Math.round(raw), ...(label && weakest !== null ? { score_weakest: `${label} ${Math.round(weakest)}` } : {}) };
}

/** CVL-461 S32 — summary.duplicates (apps/web/seo-run-facts.mjs) as `duplicate_fixes`: the addresses that are one page,
 *  `main` the one to point the rest at (null: not known, choose one), `more` the addresses not listed. Absent when none. */
function duplicateFixesOfSummary(summary: Obj): Obj {
  const d = obj(summary.duplicates);
  const fixes = Array.isArray(d?.fixes) ? (d!.fixes as unknown[]).map(obj).filter((f): f is Obj => f !== null) : [];
  if (fixes.length === 0) return {};
  return { duplicate_fixes: fixes.map((f) => ({
    addresses: Array.isArray(f.members) ? (f.members as unknown[]).filter((m): m is string => typeof m === 'string') : [],
    more: numOrNull(f.more) ?? 0,
    main: strOrNull(f.main),
    settled_by: f.by === 'reader' ? 'page_reader' : 'addresses',
  })) };
}

/** CVL-444 S6: the audit read with every run's stored scan facts (summary.scan, summary.failure) taken out, for when
 *  seo_scan_stats is off: runs polled while it was on then read as they did before it. */
export function withoutScanFacts<T>(read: T): T {
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    const o = obj(v);
    if (!o) return v;
    const summary = obj(o.summary);
    if (!summary || (!('scan' in summary) && !('failure' in summary))) return o;
    const { scan: _s, failure: _f, ...rest } = summary;
    return { ...o, summary: rest };
  };
  const o = obj(read);
  return (o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, strip(v)])) : read) as T;
}

function scanStatsOf(summary: Obj): Obj {
  const scan = obj(summary.scan);
  const failure = obj(summary.failure);
  if (!scan && !failure) return {};
  return { scan_stats: { took_seconds: numOrNull(scan?.tookSeconds), pages: numOrNull(scan?.pages), failure_reason: strOrNull(failure?.reason) } };
}

// CVL-444 S22: `proof` is the crawler's "not yet proven" mark on a warning that used to be critical (D21).
// CVL-461 S14: `stake` (seo_stake_rank) — what the finding's sample pages earned in 28 days, on the first STAKE_LISTED
// findings only (the door's size budget); at least that much (`stake_window.at_least`), never a total.
const STAKE_LISTED = 10;
// CVL-463 (#15): the first SAMPLED_LISTED findings name up to SAMPLE_PATHS of their sample pages, as paths
// (cvl_page_content takes a path), so "which pages" needs no second read for them; the rest are one `issue` read away.
// The samples `issue` lists, less `notSampled`: the pages the count leaves out (a noindex expected on cart, checkout or
// account, and the pages the owner marked Not a problem), never named as pages to fix (review of #1870). Only the first ten, and only on the summary answer (a page of rows is
// already near the door's ceiling, as for layouts below): the size budget.
const SAMPLED_LISTED = 10;
const SAMPLE_PATHS = 3;
const pathOf = (u: string): string => { try { const x = new URL(u); return x.pathname + x.search; } catch { return u; } };
interface StakeOut { google_views: number | null; google_clicks: number | null; visits: number; enquiries: number; pages_counted: number }
interface Finding { id: string; title: string; severity: string; proof?: 'not-yet-proven'; pages: number; scope: string | null; lane: 'you_fix' | 'developer' | 'not_a_problem'; how_sure?: string; stake?: StakeOut; sample_paths?: string[] }
const stakeOut = (s: unknown): { stake?: StakeOut } => {
  const o = obj(s);
  if (!o) return {};
  return { stake: { google_views: numOrNull(o.googleViews), google_clicks: numOrNull(o.googleClicks), visits: numOrNull(o.visits) ?? 0,
    enquiries: numOrNull(o.enquiries) ?? 0, pages_counted: numOrNull(o.pagesCounted) ?? 0 } };
};
const proofOf = (i: Obj): { proof?: 'not-yet-proven' } => (i.proof === 'not-yet-proven' ? { proof: 'not-yet-proven' } : {});

function findingsOf(run: unknown, sharedOrder = false): { findings: Finding[]; raw: Obj[] } | null {
  const summary = obj(obj(run)?.summary);
  if (!Array.isArray(summary?.issues)) return null;
  // CVL-388 S3: the run arrives through auditTruth (seo-full-crawl.mjs): noise off, bot walls not broken.
  const issues = summary.issues as unknown[];
  const raw = issues.map(obj).filter((i): i is Obj => i !== null && typeof (i.issueId ?? i.id) === 'string');
  const findings = raw
    .map((i) => ({
      id: String(i.issueId ?? i.id),
      title: String(roomTitle(String(i.issueId ?? i.id), i.proof) ?? i.title ?? i.issueId ?? i.id), // pp1012: the room's name
      severity: String(i.severity ?? 'info'),
      ...proofOf(i),
      pages: numOrNull(i.pageCount) ?? 0,
      scope: strOrNull(i.scope),
      lane: laneOf(i.issueId ?? i.id),
      // CVL-461 S25: the issue card's own line, on a measured type; the rest share view.not_measured (the size budget).
      ...(trustMeasured(i.issueId ?? i.id, summary.crawler) ? { how_sure: trustLine(i.issueId ?? i.id, summary.crawler) as string } : {}),
      ...stakeOut(i.stake),
    }));
  // CVL-461 S13 (seo_shared_order): the room's one fix-first order; the crawler's class when it sent one, else the copy
  // table's, as Site audit reads it (impact-classes.ts).
  const byId = new Map(raw.map((i) => [String(i.issueId ?? i.id), i] as const));
  const keys = (f: Finding) => {
    const i = byId.get(f.id);
    return {
      id: f.id, severity: f.severity, pageCount: f.pages, pages: samplePages(Array.isArray(i?.samples) ? i.samples : []),
      impactClass: impactClassOf(f.id, i?.impactClass),
      stake: obj(i?.stake) ? (i!.stake as never) : null,
    };
  };
  const ordered = sharedOrder ? fixFirstSort(findings, keys)
    : findings.sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) || b.pages - a.pages || a.id.localeCompare(b.id));
  return { findings: ordered, raw };
}

function countsOf(findings: Finding[]): Obj {
  const by: Record<string, { findings: number; page_hits: number }> = {};
  for (const f of findings) {
    const row = (by[f.severity] ??= { findings: 0, page_hits: 0 });
    row.findings += 1;
    row.page_hits += f.pages;
  }
  return { findings: findings.length, by_severity: by };
}

function pixelOf(blob: Obj): Obj | null {
  const pixel = obj(blob.pixel);
  if (!pixel) return null;
  const paths = (Array.isArray(pixel.paths) ? pixel.paths : []).map(obj).filter((p): p is Obj => p !== null);
  const top = [...paths]
    .sort((a, b) => (numOrNull(b.sessions) ?? 0) - (numOrNull(a.sessions) ?? 0))
    .slice(0, AUDIT_TOP_PAGES)
    .map((p) => ({
      path: p.path ?? null,
      sessions: numOrNull(p.sessions),
      organic_sessions: numOrNull(p.organicSessions),
      conversions: numOrNull(p.conversions),
      crashes: numOrNull(p.crashes),
    }));
  return { window: { from: pixel.from ?? null, to: pixel.to ?? null }, paths_with_sessions: paths.length, pages: top };
}

function changesOf(blob: Obj): Obj | null {
  const c = obj(blob.changes);
  if (!c) return null;
  const groups = (Array.isArray(c.groups) ? c.groups : []).map(obj).filter((g): g is Obj => g !== null);
  const base = { run_id: c.runId ?? null, base_id: obj(c.base)?.id ?? null };
  if (c.split !== true) {
    return { ...base, groups: groups.map((g) => ({ change: g.change ?? null, issue_id: g.issueId ?? null, pages: numOrNull(g.pages) })) };
  }
  // CVL-444 S20 (seo_alerts_split), as the room's History says it: the page's own changes per finding, and our check
  // updates counted apart, never as the owner's fixes or new problems; the Issues tab's noise types left out.
  // The room's own gate: a type it does not show yet is counted, never named (roomShows, the plain-Node rendersInRoom).
  const kept = groups.filter((g) => !isNoiseCheck(String(g.issueId ?? '')));
  const shown = kept.filter((g) => roomShows(String(g.issueId ?? ''), c.crawler ?? null));
  // CVL-461 S21: a finding that varies between crawls is neither fixed nor new, as History and the Overview hold it.
  const unsteady = new Set((c.push === true && Array.isArray(obj(c.answer)?.unsteady) ? obj(c.answer)!.unsteady as unknown[] : []).map(String)); // seo_change_push only
  const own = shown.map((g) => ({ change: g.change ?? null, issue_id: g.issueId ?? null, pages: numOrNull(g.ownPages) })).filter((g) => (g.pages ?? 0) > 0);
  const varies = [...new Set(own.filter((g) => unsteady.has(String(g.issue_id))).map((g) => String(g.issue_id)))].sort();
  return {
    ...base,
    groups: own.filter((g) => !unsteady.has(String(g.issue_id))),
    ...(varies.length ? { varies_between_crawls: varies } : {}),
    checker_updated: shown.reduce((n, g) => n + (numOrNull(g.checker) ?? 0), 0),
    unverified: shown.reduce((n, g) => n + (numOrNull(g.unverified) ?? 0), 0),
    withheld: kept.filter((g) => !shown.includes(g)).reduce((n, g) => n + (numOrNull(g.ownPages) ?? 0), 0),
  };
}

/** The audit blob as the machine door serves it. */
/**
 * `expected`: per issue id, the pages where the finding is expected (a noindex on checkout or account
 * pages, issue-types). They do not count, as in Site audit; an issue on expected pages only is listed
 * in `expected` instead of the findings (pp972 R1b).
 */
export function auditView(blob: Obj, args: Obj, onPurpose: readonly string[] = [], expected: Readonly<Record<string, number>> = {},
  notSampled: Readonly<Record<string, readonly string[]>> = {}): Obj {
  const latest = obj(blob.latest);
  const view: Obj = {
    site_url: blob.siteUrl ?? null,
    run: runMeta(latest),
  };
  // A list crawl opened only its listed pages: the site's own crawl rides beside it.
  if (obj(blob.siteLatest)) view.site_run = runMeta(blob.siteLatest);
  if (obj(blob.measured)) view.last_done_run = runMeta(blob.measured);
  const previous = obj(blob.previous);
  view.previous_run = previous
    ? { id: previous.id ?? null, status: previous.status ?? null, started_at: previous.startedAt ?? null, finished_at: previous.finishedAt ?? null }
    : null;

  // CVL-388 S3: the findings are the latest FULL crawl, the one the screens read: a newer list
  // re-check, 0-page run, running or failed crawl never replaces it (seo-full-crawl.mjs).
  if (obj(blob.full)) view.full_run = runMeta(blob.full);
  const source = obj(blob.full) ? auditTruth(blob.full, latest) : auditTruth(latest); // pp972: the one truth
  const found = findingsOf(source, blob.sharedOrder === true);
  view.findings_from = obj(source)?.id ?? null;
  // CVL-461 S14: the windows the stake was counted over (Search Console's days, the tracker's), evidence measured.
  const sw = obj(blob.stakeWindow);
  if (sw) view.stake_window = { google: sw.google ?? null, tracker: sw.tracker ?? null, days: sw.days ?? null, at_least: true, listed: STAKE_LISTED, evidence: 'measured' };
  if (found) {
    // S3d (2026-10-15): issues the owner said are on purpose stop counting, as on the screen;
    // each finding says whether its fix could be written (writable; the writing tool was removed 16 Dec, CVL-1062).
    const purposeful = new Set(onPurpose);
    const left = (f: Finding) => f.pages - (expected[f.id] ?? 0);
    const onlyExpected = (f: Finding) => (expected[f.id] ?? 0) > 0 && left(f) <= 0;
    const counted = found.findings.filter((f) => !purposeful.has(f.id) && !onlyExpected(f))
      .map((f) => ({ ...f, pages: expected[f.id] ? left(f) : f.pages, writable: isFixable(f.id) }));
    view.expected = found.findings.filter((f) => !purposeful.has(f.id) && (expected[f.id] ?? 0) > 0).map((f) => ({ id: f.id, pages: expected[f.id] }));
    view.on_purpose = found.findings.filter((f) => purposeful.has(f.id)).map((f) => f.id);
    view.counts = countsOf(counted);
    // CVL-388 S3: who acts on what, in the three lanes the screens use.
    view.lanes = Object.fromEntries((['you_fix', 'developer', 'not_a_problem'] as const).map((lane) => {
      const of = counted.filter((f) => f.lane === lane);
      return [lane, { issues: of.length, page_hits: of.reduce((n, f) => n + f.pages, 0) }];
    }));
    const rawOf = new Map(found.raw.map((r) => [String(r.issueId ?? r.id), r] as const));
    const listed = counted.slice(0, AUDIT_ISSUES_MAX).map((f, i) => {
      if (i < SAMPLED_LISTED && args.limit === undefined && args.cursor === undefined) {
        const samples = rawOf.get(f.id)?.samples;
        const skip = new Set(notSampled[f.id] ?? []);
        f = { ...f, sample_paths: samplePages(Array.isArray(samples) ? samples : []).filter((u) => !skip.has(u)).slice(0, SAMPLE_PATHS).map(pathOf) };
      }
      if (i < STAKE_LISTED || !f.stake) return f;
      const { stake: _s, ...rest } = f;
      return rest;
    });
    view.findings = listed;
    // CVL-461 S25: a finding without how_sure is one the real-page set has not measured; one sentence says so for the
    // list. trustLine is null when the crawl carries no real-page measures, and for a note about the crawl itself
    // (CVL-890: not a check of the site, so it carries no line and asks for none).
    const crawler = obj(obj(source)?.summary)?.crawler;
    if (listed.some((f) => f.how_sure === undefined && trustLine(f.id, crawler) !== null)) view.not_measured = NOT_MEASURED_LISTED;
    if (counted.length > AUDIT_ISSUES_MAX) view.findings_truncated = true;
    // CVL-461 S12 (seo_layout_items): each layout the listed findings are template-wide in, once, with the ids of those
    // findings — one fix in the layout covers them on its pages. Said here rather than on every finding, and only on the
    // summary answer (not a page of rows, which is already near the door's size ceiling): the size budget.
    // Only findings this answer lists (not those marked on purpose, only on expected pages, or past the cut).
    if (blob.layoutItems === true && found && args.limit === undefined && args.cursor === undefined) {
      const listed = new Set((view.findings as Finding[]).map((f) => f.id));
      const byLayout = new Map<string, { pattern: string; label: string; layout_pages: number; findings: string[] }>();
      for (const [issueId, l] of layoutsByIssue(obj(obj(source)?.summary)?.templates)) {
        if (!listed.has(issueId)) continue;
        const at = byLayout.get(l.id) ?? { pattern: l.pattern, label: l.label, layout_pages: l.layoutPages, findings: [] };
        at.findings.push(issueId);
        byLayout.set(l.id, at);
      }
      view.layouts = Object.fromEntries(byLayout);
    }
  } else {
    view.counts = null;
    view.lanes = null;
    view.findings = [];
    if (source) view.findings_note = 'This crawl did not store what it found in the form this summary reads. cvl_site_pages lists its pages.';
  }

  const issueId = typeof args.issue === 'string' ? args.issue.trim() : '';
  if (issueId !== '') {
    const raw = found?.raw.find((i) => (i.issueId ?? i.id) === issueId) ?? null;
    view.issue = raw
      ? {
        id: issueId,
        title: raw.title ?? null,
        severity: raw.severity ?? null,
        ...proofOf(raw),
        category: raw.category ?? null,
        scope: raw.scope ?? null,
        pages: numOrNull(raw.pageCount),
        affected_percent: numOrNull(raw.affectedPercent),
        fix: raw.fix ?? null,
        sample_pages: Array.isArray(raw.samples) ? raw.samples.slice(0, 10) : raw.url ? [raw.url] : [],
        ...(obj(raw.evidence) ? { evidence_by_page: raw.evidence } : {}),
      }
      : null;
    if (!raw) view.issue_note = `No issue ${issueId} in this crawl. The ids are in the list (the findings field).`;
  }

  view.top_pages = pixelOf(blob);
  view.changes = changesOf(blob);
  view.past_runs = (Array.isArray(blob.runs) ? blob.runs : []).map(obj).filter((r): r is Obj => r !== null).map((r) => ({
    id: r.id ?? null,
    status: r.status ?? null,
    started_at: r.startedAt ?? null,
    finished_at: r.finishedAt ?? null,
    score: obj(r.score)?.display ?? null,
  }));

  // Page rows only when asked for, a page at a time.
  if (args.limit !== undefined || args.cursor !== undefined) {
    const pages = obj(source)?.pages;
    if (Array.isArray(pages)) {
      const page = slice(pages, args, AUDIT_PAGE_ROWS, AUDIT_PAGE_ROWS_MAX);
      Object.assign(view, { pages: page.rows, pages_total: page.total, truncated: page.truncated, next_cursor: page.next_cursor });
    } else {
      Object.assign(view, {
        pages: [],
        pages_total: null,
        truncated: false,
        next_cursor: null,
        pages_note: 'This crawl keeps its page rows on the crawler. Read them with cvl_site_pages, one page of rows at a time.',
      });
    }
  }
  return view;
}

/**
 * pp972 R1b: the pages where a noindex is expected (checkout, account), per issue id, read the way
 * Site audit reads them (issue-types). The crawler not answering: none, so the stored counts stand.
 */
export async function expectedPages(db: { query: (sql: string, params?: unknown[]) => Promise<any> }, ws: string, read: Obj): Promise<Record<string, number>> {
  return (await expectedOf(db, ws, read)).counts;
}

/** expectedPages with the pages themselves, per issue id: what CVL-463's sample_paths leaves out (review of #1870). */
export async function expectedOf(db: { query: (sql: string, params?: unknown[]) => Promise<any> }, ws: string, read: Obj): Promise<{ counts: Record<string, number>; urls: Record<string, string[]> }> {
  const none = { counts: {}, urls: {} };
  const run = obj(read.full) ?? obj(read.latest);
  const issues = (Array.isArray(obj(run?.summary)?.issues) ? obj(run?.summary)!.issues : []) as unknown[];
  const pool = { query: async (sql: string, params?: unknown[]) => { const r = await db.query(sql, params); return { rows: Array.isArray(r) ? r : r?.rows ?? [] }; } };
  // CVL-398 (0459): pages the owner marked "not a problem" count as expected too, as on the screen.
  const marked = await pageMarks(pool, ws);
  const ids = [...new Set(issues.map((i) => String(obj(i)?.issueId ?? '')).filter((id) => EXPECTED_NOINDEX.issues.includes(id) || marked.has(id)))];
  if (!run?.id || !ids.length) return none;
  const { rows: [row] } = await pool.query(
    'select task_id, provider, status, (pages is null) as rows_elsewhere from seo_audit_runs where id = $1 and workspace_id = $2', [run.id, ws]);
  if (!row) return none;
  // CVL-461 S29: the page reader's pre-mark, through the shared flag reader (as Site audit and the dashboard read it).
  const types = await issueTypesFor(pool, process.env, ws, row, ids, { isFlagOn: (_p: unknown, name: string) => isFlagOn(db as never, name) }).catch(() => null);
  const issuesOut = types?.issues ?? [];
  return {
    counts: Object.fromEntries(issuesOut.map((t) => [t.issueId, t.expected.reduce((n, e) => n + e.count, 0)])),
    urls: Object.fromEntries(issuesOut.map((t) => [t.issueId, t.expected.flatMap((e) => e.urls ?? [])])),
  };
}
