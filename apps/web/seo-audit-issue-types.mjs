// PT21 — A CRAWL'S FINDINGS BY PAGE TYPE, joined at read time.
//
// GET /seo/audit/issue-types?ws=&run=<seo_audit_runs.id>&issues=<id,id,…>
//
// For each finding asked for (at most ISSUE_TYPES_MAX a request, so one request
// stays well inside a function's time), every page it is on — the crawler's
// issue-pages door, paged whole — joined to the page type store by the store's
// own key, cvl_page_path_key(url) (0311). Read at request time, so a type set a
// moment ago regroups every crawl already stored.
//
//   -> { runId, inUse, available, issues: [{ issueId, total, groups: [{ key, count }],
//                                              expected: [{ type, count, urls }] }] }
//
// GROUPING IS NOT HIDING: a page is grouped under the type it SHOWS (Confirmed or
// Estimated); Needs you and Not sorted yet are groups of their own; a page the
// store has no row for is Not sorted yet. EXPECTING IS: only a TRUSTED type —
// trustedType() in packages/db/src/page-types/trust.ts, said here in SQL because
// an .mjs cannot import it (the test holds the two equal) — may move a page out
// of a finding, and only for the noindex findings on cart, checkout and
// thank-you pages (EXPECTED_NOINDEX), and on the platform's own account pages (ACCOUNT_PAGES,
// owner ruling PT-Q6). Groups plus expected pages add up to
// `total`, exactly: the grouped list reconciles with the ungrouped one.
//
// Never leaves the database: platform_certain, basis, rules_type, asked_type.

import { SpiderError, hasSpiderCredentials, spiderCall, spiderNativePage } from './seo-spider-client.mjs';
import { FULL_CRAWL_SQL } from './seo-full-crawl.mjs';
import { readerMayAct } from './src/dashboard/seo/reader-gate.js';
// CVL-463 (#28): every SEO JSON writer leaves scrubbed like the room's (seo-money-scrub.mjs).
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';
import { leftOutOf } from './seo-share-report.mjs';

/** The most pages the crawler hands back for one finding per request (its MAX_LIMIT). */
export const ISSUE_PAGES_MAX = 500;

/**
 * ONE PAGE OF THE PAGES A FINDING IS ON: GET /api/crawl/issue-pages,
 * `{ total, rows: [{ url, evidence? }] }`, offset-paged, at most ISSUE_PAGES_MAX.
 * Under THIS workspace's tenant.
 */
function spiderIssuePages(env, { ws, runId, issueId, offset = 0, limit = ISSUE_PAGES_MAX }) {
  const qs = new URLSearchParams({ runId: String(runId), issueId: String(issueId), limit: String(limit), offset: String(offset) });
  return spiderCall(env, `/api/crawl/issue-pages?${qs.toString()}`, { ws, timeoutMs: 30_000 });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISSUE_ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;

/** Findings one request may ask for. */
export const ISSUE_TYPES_MAX = 10;

/** The 17 types in their fixed order, then the two groups that are not a type (packages/db/src/page-types/types.ts). */
const GROUP_ORDER = [
  'home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup', 'contact',
  'booking', 'service', 'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'search', 'other',
  'needs_you', 'not_sorted',
];

/**
 * A noindex is expected, not a finding, on these pages (Page types epic PT21; F-Q8: only a
 * trusted type may change an expectation). The two findings that say "this page refuses
 * indexing" of the page itself; not the ones about links or sitemaps pointing at it.
 */
export const EXPECTED_NOINDEX = Object.freeze({
  issues: Object.freeze(['blocked-by-directive', 'meta-robots-none']),
  // CVL-388 R-S5-08: a search results page is noindex on purpose (Shopify and most platforms mark it so).
  types: Object.freeze(['cart', 'checkout', 'thank_you', 'search']),
});

/**
 * Owner ruling PT-Q6 (2026-10-14): a noindex is expected on the platform's OWN account pages too,
 * known by the platform's address convention on a site that runs on that platform. No type of their own:
 * these pages are counted as `account` in `expected` only. Any other login-looking address, or
 * one on another platform (or none known), stays a finding.
 */
export const ACCOUNT_PAGES = Object.freeze({
  shopify: Object.freeze(['/account', '/account/login', '/account/register']),
  woocommerce: Object.freeze(['/my-account', '/my-account/*']),
});

/** A locale segment in front of the platform's own address (rules-v2.ts LOCALE). */
const LOCALE = /^[a-z]{2}(?:[-_][a-z0-9]{2,4})?$/;

/** The address without a leading locale segment: /ar/account/login → /account/login. */
function unlocaled(pathKey) {
  const segs = String(pathKey ?? '').split('/').filter(Boolean);
  return `/${(segs.length > 1 && LOCALE.test(segs[0]) ? segs.slice(1) : segs).join('/')}`;
}

/** Whether a page's key is the platform's own account page. */
export function isAccountPage(pathKey, platform) {
  const p = unlocaled(pathKey);
  return (ACCOUNT_PAGES[platform] ?? []).some((a) => (a.endsWith('/*') ? p === a.slice(0, -2) || p.startsWith(a.slice(0, -1)) : p === a));
}

/** Could this be any platform's account page? Only then is the site's platform worth a read. */
const accountLike = (pathKey) => /^\/(account|my-account)(\/|$)/.test(unlocaled(pathKey));

/** trustedType() in SQL, over a page_types alias: the type, when Confirmed or platform-certain Estimated; else null. */
export const TRUSTED_TYPE_SQL = (t) =>
  `case when ${t}.type is not null and (${t}.status = 'confirmed' or (${t}.status = 'estimated' and ${t}.platform_certain is true)) then ${t}.type end`;

const TYPES_SQL = `
  select u.url, cvl_page_path_key(u.url) as path_key, t.status, t.type, ${TRUSTED_TYPE_SQL('t')} as trusted
    from unnest($2::text[]) as u(url)
    left join page_types t on t.workspace_id = $1 and t.path_key = cvl_page_path_key(u.url)`;

// A FINISHED crawl's page lists never change: keep the newest in this process, bounded by the
// number of lists and by the addresses held across all of them.
const CACHE_MAX = 300;
const CACHE_URLS_MAX = 200_000;
const cache = new Map();
let cachedUrls = 0;
function remember(key, urls) {
  if (urls.length > CACHE_URLS_MAX || cache.has(key)) return;
  cache.set(key, urls);
  cachedUrls += urls.length;
  while (cache.size > CACHE_MAX || cachedUrls > CACHE_URLS_MAX) {
    const [oldest, list] = cache.entries().next().value;
    cache.delete(oldest);
    cachedUrls -= list.length;
  }
}

/** Every page a finding is on, offset-paged until the crawler's own total is covered: its rows ({ url, judged? }). */
async function issueRows(env, ws, runId, issueId, done) {
  const key = `${ws}|${runId}|${issueId}`;
  if (done && cache.has(key)) return cache.get(key);
  const rows = [];
  for (;;) {
    const page = await spiderIssuePages(env, { ws, runId, issueId, offset: rows.length, limit: ISSUE_PAGES_MAX });
    const batch = (Array.isArray(page?.rows) ? page.rows : []).filter((r) => typeof r?.url === 'string')
      .map((r) => (r.judged === 'deliberate' ? { url: r.url, judged: 'deliberate', lang: typeof r.lang === 'string' ? r.lang : null } : { url: r.url }));
    rows.push(...batch);
    // An empty page ends it: a crawler that disagrees with its own count cannot spin this.
    if (batch.length === 0 || rows.length >= Number(page?.total ?? 0)) break;
  }
  if (done) remember(key, rows);
  return rows;
}
const issueUrls = async (...a) => (await issueRows(...a)).map((r) => r.url);

/** CVL-461 S29: the expected group of the noindex pages the crawler's page reader judged meant to stay out of search. */
export const PAGE_READER = 'page_reader';
/**
 * [removed when published: a note that named a real site or a private business detail]
 * the gate What to do uses too (reader-gate.js: the run's verified field, and D26's languages). `crawler`: the run's
 * summary.crawler.
 */
export function readerJudged(rows, crawler) {
  return new Set((rows ?? []).filter((r) => r?.judged === 'deliberate' && typeof r.url === 'string' && readerMayAct(r.url, r.lang, crawler))
    .map((r) => r.url));
}
/** CVL-461 S29: the runtime flag (default OFF) every door reads, through its own shared reader (runtime-flags.ts). */
export const PREMARK_FLAG = 'seo_noindex_premark';

/**
 * The site's platform (PT-Q6): Shopify when the store read a Shopify convention on any page;
 * otherwise the platform most of the crawl's pages recorded (or a platform's own files among their
 * resources). Null when nothing says, or the crawler does not answer: then no account page is
 * expected and the finding stays.
 */
async function sitePlatform(pool, env, ws, runId) {
  const { rows } = await pool.query(
    `select exists (select 1 from page_types where workspace_id = $1 and facts::text like '%"on_shopify"%') as shopify`, [ws]);
  if (rows[0]?.shopify) return 'shopify';
  let page;
  try { page = await spiderNativePage(env, { ws, runId, limit: 100 }); } catch { return null; }
  const counts = new Map();
  for (const r of Array.isArray(page?.rows) ? page.rows : []) {
    const files = (Array.isArray(r?.resources) ? r.resources : []).map((x) => (typeof x === 'string' ? x : String(x?.url ?? '')));
    const p = r?.pageFacts?.platform
      ?? (files.some((u) => /^https?:\/\/cdn\.shopify\.com\//i.test(u)) ? 'shopify'
        : files.some((u) => /\/wp-content\/plugins\/woocommerce\//i.test(u)) ? 'woocommerce' : null);
    if (p && p !== 'other') counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

/** The group a page is counted in: the type it shows, Needs you, or Not sorted yet. */
function groupOf(row) {
  if (row?.status === 'needs_you') return 'needs_you';
  if ((row?.status === 'confirmed' || row?.status === 'estimated') && row.type) return row.type;
  return 'not_sorted';
}

/** One finding's pages, counted by group and expectation. Exported for the digest and tests. */
export function countIssue(issueId, urls, byUrl, platform = null, marked = new Set(), reader = new Set()) {
  const groups = new Map();
  const expected = new Map();
  const expectable = EXPECTED_NOINDEX.issues.includes(issueId);
  for (const url of urls) {
    const row = byUrl.get(url);
    // CVL-398 (0459): a page the owner marked "not a problem" for this finding is not counted.
    // CVL-461 S29 (seo_noindex_premark): a noindex page the page reader judged deliberate starts as Not a problem.
    const on = marked.has(url) ? NOT_A_PROBLEM : !expectable ? null : reader.has(url) ? PAGE_READER
      : row?.trusted && EXPECTED_NOINDEX.types.includes(row.trusted) ? row.trusted
        : platform && isAccountPage(row?.path_key, platform) ? 'account' : null;
    if (on) {
      const e = expected.get(on) ?? { type: on, count: 0, urls: [] };
      e.count += 1;
      e.urls.push(url);
      expected.set(on, e);
      continue;
    }
    const key = groupOf(row);
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return {
    issueId,
    total: urls.length,
    groups: GROUP_ORDER.filter((k) => groups.has(k)).map((key) => ({ key, count: groups.get(key) })),
    expected: [...EXPECTED_NOINDEX.types, 'account', PAGE_READER, NOT_A_PROBLEM].filter((k) => expected.has(k)).map((k) => expected.get(k)),
  };
}

export function createAuditIssueTypesRoute({ pool, env, isFlagOn = undefined }) {
  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
  };

  return async function handleIssueTypes(res, ws, params) {
    const runId = params.get('run') ?? '';
    if (!UUID_RE.test(runId)) return json(res, 400, { error: 'bad_run' });
    const ids = [...new Set(String(params.get('issues') ?? '').split(',').filter(Boolean))];
    if (ids.length > ISSUE_TYPES_MAX || !ids.every((id) => ISSUE_ID_RE.test(id))) {
      return json(res, 400, { error: 'bad_query', field: 'issues', reason: `At most ${ISSUE_TYPES_MAX} finding ids a request.` });
    }

    const { rows } = await pool.query(
      'select task_id, provider, status, (pages is null) as rows_elsewhere from seo_audit_runs where id = $1 and workspace_id = $2',
      [runId, ws],
    );
    const run = rows[0];
    if (!run) return json(res, 404, { error: 'not_found' });
    let out;
    try {
      out = await issueTypesFor(pool, env, ws, run, ids, { isFlagOn });
    } catch (error) {
      if (error instanceof SpiderError && error.status === 404) return json(res, 404, { error: 'not_found' });
      if (error instanceof SpiderError || error?.crawler) {
        return json(res, 502, {
          error: 'crawler_unavailable',
          reason: 'The crawler did not hand back these pages just now. Nothing about the site was concluded from that.',
        });
      }
      throw error;
    }
    return json(res, 200, out);
  };
}

/**
 * pp972: one finding list's page types for a stored run (task_id, provider, status, rows_elsewhere),
 * the same answer for Site audit (the route above) and the SEO dashboard. Throws when the crawler
 * does not hand the pages back.
 */
/** The expected group of the pages an owner marked "not a problem" for one finding (0459). */
export const NOT_A_PROBLEM = 'not_a_problem';

/**
 * CVL-398 (0459): the pages the owner marked "not a problem", by finding: Map(issue id → Set of page URLs).
 */
export async function pageMarks(pool, ws) {
  // Never fails a read: before 0459 (42P01), or with the table unreadable, no page is marked (as onPurpose).
  const { rows } = await pool.query('select issue_id, page_url from seo_issue_not_a_problem_pages where workspace_id = $1', [ws])
    .catch(() => ({ rows: [] }));
  const out = new Map();
  for (const r of rows) out.set(r.issue_id, (out.get(r.issue_id) ?? new Set()).add(r.page_url));
  return out;
}

/**
 * CVL-398: whether `page` is one of `issueId`'s pages on the latest full crawl (or the run `runId`), exactly as the counts read it:
 * true, false, or null when the counts cannot use a page mark (no page types in use, a crawl stored whole,
 * the crawler unreachable). A mark is saved only on true, so a mark that never counts is never said to.
 */
export async function pageListed(pool, env, ws, issueId, page, runId = null) {
  // Review of #1482: Site audit sends the run it shows, so the page is checked on the list the owner pressed it in.
  // Only a full crawl, as the counts read: a re-check, a running or failed run is never one a mark counts on.
  const byId = UUID_RE.test(String(runId ?? ''));
  const { rows: [run] } = await pool.query(
    `select task_id, provider, status, (pages is null) as rows_elsewhere from seo_audit_runs
      where workspace_id = $1 and ${FULL_CRAWL_SQL} and coalesce(jsonb_array_length(summary -> 'run' -> 'config' -> 'listUrls'), 0) = 0
      ${byId ? 'and id = $2' : ''} order by started_at desc limit 1`, byId ? [ws, runId] : [ws]);
  if (!run || !run.rows_elsewhere || run.provider !== 'spider' || !run.task_id || !hasSpiderCredentials(env)) return null;
  const inUse = await pool.query('select exists (select 1 from page_types where workspace_id = $1) as in_use', [ws])
    .then((r) => Boolean(r.rows[0]?.in_use)).catch(() => false);
  if (!inUse) return null;
  return issueUrls(env, ws, run.task_id, issueId, run.status === 'done').then((urls) => urls.includes(page)).catch(() => null);
}

/**
 * Whether a run's findings have page types to read: `inUse` (the site has stored page types) and `available` (the
 * crawler keeps which page each finding is on). Never calls the crawler (CVL-500 B: the room's audit line reads it).
 */
/**
 * CVL-463 item 27 (#1482): the owner's decisions Site audit's counts apply, for the surfaces outside the room (the
 * Export): on purpose (0333), and per finding the pages left out (marked Not a problem, noindex where it belongs), read
 * through issueTypesFor exactly as GET /seo/audit/issue-types reads them, so the gate is the same (no page types in
 * use, a crawl stored whole, the crawler not answering: nothing left out, the count stands, as on the screen).
 * `run` as issueTypesFor takes it: { task_id, provider, status, rows_elsewhere }. Never throws.
 * @returns {Promise<{ onPurpose: string[], leftOut: Record<string, { count: number, urls: string[] }> }>}
 */
export async function auditDecisions(pool, env, ws, run, ids, opts = {}) {
  const onPurpose = await pool.query('select issue_id from seo_issue_on_purpose where workspace_id = $1 order by issue_id', [ws])
    .then((r) => r.rows.map((x) => x.issue_id)).catch(() => []);
  const marks = await pageMarks(pool, ws);
  const open = [...new Set(ids)].filter((id) => !onPurpose.includes(id) && (EXPECTED_NOINDEX.issues.includes(id) || marks.has(id)));
  if (!run?.task_id || open.length === 0) return { onPurpose, leftOut: {} };
  const isFlagOn = opts.isFlagOn ?? ((p, name) => p.query('select enabled from runtime_flags where name = $1', [name]).then((r) => r.rows[0]?.enabled === true));
  const types = await issueTypesFor(pool, env, ws, run, open, { isFlagOn }).catch(() => null);
  return { onPurpose, leftOut: leftOutOf(types?.issues ?? []) };
}

export async function issueTypesState(pool, env, ws, run) {
  const inUse = await pool.query('select exists (select 1 from page_types where workspace_id = $1) as in_use', [ws])
    .then((r) => Boolean(r.rows[0]?.in_use))
    // A database the store has not reached yet (0311 not applied): no page types to group by.
    .catch((error) => { if (error?.code === '42P01') return false; throw error; });
  // A crawl stored whole never kept which page a finding is on (seo-audit-rows.mjs header).
  const available = !inUse || Boolean(run.rows_elsewhere && run.provider === 'spider' && run.task_id && hasSpiderCredentials(env));
  return { inUse, available };
}

/** `opts.isFlagOn(pool, name)`: the door's shared flag reader; without one the page reader's pre-mark reads off. */
export async function issueTypesFor(pool, env, ws, run, ids, opts = {}) {
  const { inUse, available } = await issueTypesState(pool, env, ws, run);
  const base = { runId: run.task_id ?? null, inUse, available: true, issues: [] };
  if (!inUse) return base;
  if (!available) return { ...base, available: false };
  const lists = new Map();
  const readers = new Map();
  const premark = opts.isFlagOn ? await Promise.resolve(opts.isFlagOn(pool, PREMARK_FLAG)).catch(() => false) : false;
  // The run's crawler block (its verifiedFields), read only when the pre-mark is on.
  const crawler = premark ? await pool.query(`select summary -> 'crawler' as crawler from seo_audit_runs where workspace_id = $1 and task_id = $2 limit 1`,
    [ws, run.task_id]).then((r) => r.rows[0]?.crawler ?? null).catch(() => null) : null;
  try {
    await Promise.all(ids.map(async (id) => {
      const rows = await issueRows(env, ws, run.task_id, id, run.status === 'done');
      lists.set(id, rows.map((r) => r.url));
      if (premark) readers.set(id, readerJudged(rows, crawler));
    }));
  } catch (error) {
    if (error instanceof SpiderError) throw error;
    throw Object.assign(new Error('crawler_unavailable'), { crawler: true, cause: error });
  }
  const all = [...new Set([...lists.values()].flat())];
  const { rows: typed } = all.length ? await pool.query(TYPES_SQL, [ws, all]) : { rows: [] };
  const byUrl = new Map(typed.map((r) => [r.url, r]));
  // The site's platform, only when a noindex finding is on an address an account page could have.
  const askPlatform = ids.some((id) => EXPECTED_NOINDEX.issues.includes(id)
    && (lists.get(id) ?? []).some((u) => accountLike(byUrl.get(u)?.path_key)));
  const platform = askPlatform ? await sitePlatform(pool, env, ws, run.task_id) : null;
  const marks = await pageMarks(pool, ws);
  return { ...base, issues: ids.map((id) => countIssue(id, lists.get(id) ?? [], byUrl, platform, marks.get(id), readers.get(id))) };
}
