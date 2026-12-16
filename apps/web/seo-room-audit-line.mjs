// CVL-500 B — Site audit's counts and the SEO set-up's own rows, for GET /seo/room.
//
// Home, What to do, setup's crawl banner and the SEO Overview say what the crawl found from this read. The counts are
// Site audit's own: the runs are picked by SEO_AUDIT_SQL's own FROMs (seo-full-crawl.mjs, no row limit), the run shown
// by auditRunShown (set-aside pages out behind seo_digest_audit_truth, the newest re-check only) and counted by the
// tile's own helpers (open-counts.js). Page types (Not a problem pages, expected noindex) come from the crawler's page
// lists, which this read never asks for: while they could move one of the shown issues, the counts are the untyped ones,
// marked `maybeExpected` (the line says "some may be expected"), so the owner always has a number and never one said to
// be the tile's when it may not be. Bounded: one light statement per read; the two runs' summaries only when the newest
// run changed, kept as issue ids only, in a cache capped by bytes. Only counts leave this module.
import { FULL_CRAWL_SQL, FULL_SHOWN_FROM, LATEST_RUN_FROM, isFullCrawl } from './seo-full-crawl.mjs';
import { EXPECTED_NOINDEX, issueTypesState, pageMarks } from './seo-audit-issue-types.mjs';
import { auditRunShown } from './src/dashboard/seo/room/screens/audit/run-shown.js';
import { countedIssues, openCounts } from './src/dashboard/seo/room/screens/audit/open-counts.js';
import { issuesWithTypes } from './src/dashboard/seo/issue-severity.js';

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const q = async (db, sql, params) => rowsOf(await db.query(sql, params));

/** CVL-444 S2: Site audit's set-aside switch (seo-server.mjs reads the same flag into /seo/audit's `setAside`). */
export const SET_ASIDE_FLAG = 'seo_digest_audit_truth';

// Which runs Site audit shows, and whether the shown full crawl is the site's first: ids and states only.
const RUN_COLS = 'id, status, source, started_at, finished_at, task_id, provider, (pages is null) as rows_elsewhere';
const RUNS_SQL = `
with l as (select ${RUN_COLS} ${LATEST_RUN_FROM}),
     f as (select ${RUN_COLS} ${FULL_SHOWN_FROM})
select (select row_to_json(l) from l) as latest, (select row_to_json(f) from f) as full,
       not exists (select 1 from seo_audit_runs o where o.workspace_id = $1 and ${FULL_CRAWL_SQL}
                    and o.started_at < coalesce((select started_at from f), (select started_at from l))) as first`;

// What auditRunShown reads of a summary (isFullCrawl, trueRun, withRecheck, withSetAside, the pages count).
const SUMMARIES_SQL = `
select id::text as id, jsonb_build_object('documents', summary -> 'documents', 'issues', summary -> 'issues',
  'run', jsonb_build_object('startUrl', summary #> '{run,startUrl}', 'pagesCrawled', summary #> '{run,pagesCrawled}',
    'config', jsonb_build_object('listUrls', summary #> '{run,config,listUrls}'))) as summary
  from seo_audit_runs where workspace_id = $1 and id::text = any($2::text[])`;

/** The cache's ceiling, in bytes of what it keeps (issue ids and a few facts per workspace). */
export const AUDIT_LINE_CACHE_BYTES = 2_000_000;
const cache = new Map(); // ws -> { key, bytes, body }
let cacheBytes = 0;
let cacheCap = AUDIT_LINE_CACHE_BYTES;
/** Tests: a smaller ceiling, so eviction is exercised. */
export function setAuditLineCacheCap(bytes) { cacheCap = bytes; }
/** What the cache holds now, in bytes (tests). */
export const auditLineCacheBytes = () => cacheBytes;
function remember(ws, entry) {
  const old = cache.get(ws);
  if (old) { cache.delete(ws); cacheBytes -= old.bytes; }
  if (entry.bytes > cacheCap) return;
  cache.set(ws, entry);
  cacheBytes += entry.bytes;
  while (cacheBytes > cacheCap) {
    const [k, e] = cache.entries().next().value;
    cache.delete(k);
    cacheBytes -= e.bytes;
  }
}

const runOf = (r, summary) => (r ? { id: r.id, status: r.status, source: r.source, startedAt: r.started_at, finishedAt: r.finished_at, summary } : null);

/** The run Site audit shows with set-aside off or on, kept as what the counts need: its issues' ids, and its facts. */
function shownOf(latest, full, setAside, rows) {
  const { shown } = auditRunShown({ latest, full, ...(setAside ? { setAside: true } : {}) });
  if (!isFullCrawl(shown)) return { full: false, failed: shown?.status === 'failed' };
  const row = rows.find((r) => String(r.id) === String(shown.id)) ?? {};
  return {
    full: true, pages: Number(shown.summary?.documents ?? 0), finishedAt: shown.finishedAt ?? null,
    run: { task_id: row.task_id ?? null, provider: row.provider ?? null, rows_elsewhere: Boolean(row.rows_elsewhere) },
    issues: (shown.summary?.issues ?? []).map((i) => ({ issueId: i.issueId, pageCount: i.pageCount ?? 0, ...(i.scope ? { scope: i.scope } : {}) })),
  };
}

/**
 * GET /seo/room `audit`: `{ kind: 'done', issues, youFix, developer, pages, finishedAt, first, maybeExpected? }` (Site
 * audit's tile and its "You fix it" / "Your developer" groups; `maybeExpected` while page types could move a shown
 * issue), `{ kind: 'failed' }` when the run shown failed; null when there is nothing to count.
 * `onPurpose`: issue ids the owner said are on purpose; `marked`: the issue ids with pages marked Not a problem.
 */
export async function readAuditLine(db, ws, { isFlagOn, onPurpose = [], marked = new Set() } = {}) {
  const [r] = await q(db, RUNS_SQL, [ws]);
  if (!r?.latest) return null;
  const key = `${r.latest.id}|${r.latest.status}|${r.full?.id ?? ''}`;
  let body = cache.get(ws)?.key === key ? cache.get(ws).body : null;
  if (!body) {
    const ids = [r.latest.id, r.full?.id].filter(Boolean).map(String);
    const sums = new Map((await q(db, SUMMARIES_SQL, [ws, ids])).map((s) => [s.id, s.summary]));
    const latest = runOf(r.latest, sums.get(String(r.latest.id)) ?? null);
    const full = runOf(r.full, sums.get(String(r.full?.id)) ?? null);
    const rows = [r.latest, r.full].filter(Boolean);
    body = { first: Boolean(r.first), plain: shownOf(latest, full, false, rows), aside: shownOf(latest, full, true, rows) };
    remember(ws, { key, body, bytes: JSON.stringify(body).length + key.length + ws.length });
  }
  const setAside = isFlagOn ? await Promise.resolve(isFlagOn(db, SET_ASIDE_FLAG)).catch(() => false) : false;
  const v = setAside ? body.aside : body.plain;
  if (!v.full) return v.failed ? { kind: 'failed' } : null;
  const facts = { pages: v.pages, finishedAt: v.finishedAt, first: body.first };
  const issues = countedIssues({ summary: { issues: v.issues } }, onPurpose);
  // Page types can move a noindex finding or one with pages marked Not a problem into Expected (the tile's holdList
  // waits for them); this read never asks the crawler for them, so those counts are said as maybe expected.
  const movable = issues.some((i) => (i.scope ?? 'page') === 'page' && i.pageCount > 0 && (EXPECTED_NOINDEX.issues.includes(i.issueId) || marked.has(i.issueId)));
  const st = movable ? await issueTypesState({ query: async (sql, params) => ({ rows: await q(db, sql, params) }) }, process.env, ws, v.run) : null;
  return { kind: 'done', ...openCounts(issuesWithTypes(issues, null)), ...facts, ...(st?.inUse && st.available ? { maybeExpected: true } : {}) };
}

// CVL-500 A: the newest crawl of the site that ran or is running (not failed, not a list re-check, not a free scan —
// as seo-audit-poll.mjs reads it), so setup's crawl step does not start a second one the same day (Wizard.jsx).
export async function lastCrawlOf(db, ws) {
  const [last] = await q(db, `select started_at, status from seo_audit_runs where workspace_id = $1 and status <> 'failed' and coalesce(source, 'app') not in ('list', 'free-scan') order by started_at desc limit 1`, [ws]);
  return last?.started_at ? { startedAt: new Date(last.started_at).toISOString(), status: last.status === 'posted' ? 'running' : 'done' } : null;
}
// S3d: issues the owner said are on purpose (0333); before 0333 is applied: none.
export const onPurposeOf = async (db, ws) => (await q(db, 'select issue_id from seo_issue_on_purpose where workspace_id = $1 order by issue_id', [ws]).catch(() => [])).map((r) => r.issue_id);
// CVL-398 (0459): the pages marked not a problem, by issue.
export const marksOf = (db, ws) => pageMarks({ query: async (sql, params) => ({ rows: await q(db, sql, params) }) }, ws);

/**
 * CVL-500 B — GET /seo/audit-line: the line on Home, What to do and setup, and nothing else of the room: the newest
 * crawl's state (`lastCrawl`) and Site audit's counts (`audit`), as GET /seo/room sends them (seo-room-dashboard.mjs readRoom reads the same helpers).
 */
export async function readAuditLineRoom(db, ws, _p = {}, opts = {}) {
  const [lastCrawl, onPurpose, marks] = [await lastCrawlOf(db, ws), await onPurposeOf(db, ws), await marksOf(db, ws)];
  return { lastCrawl, audit: await readAuditLine(db, ws, { isFlagOn: opts.isFlagOn, onPurpose, marked: marks }) };
}

/** The work the SEO wizard sets up, from its own rows: keywords found for the market, competitors in use, Search Console. */
export async function readSetupFacts(db, ws, loc) {
  const [r] = await q(db,
    `select (select count(*)::int from seo_keyword_page_map where workspace_id = $1 and location_code = $2) as keywords,
            (select count(*)::int from seo_competitor_scores where workspace_id = $1 and location_code = $2 and used) as competitors,
            exists (select 1 from connections where workspace_id = $1 and provider = 'google_search_console' and status = 'connected') as gsc`, [ws, loc]);
  return { keywords: r?.keywords ?? 0, competitors: r?.competitors ?? 0, searchConsole: Boolean(r?.gsc) };
}
