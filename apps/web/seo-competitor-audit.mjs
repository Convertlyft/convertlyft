// CVL-461 S52 — A FULL SITE AUDIT OF A COMPETITOR, ON REQUEST (owner D17/D17b, 10-22). The MCP and API could already
// crawl any public site (cvl_crawl_start, packages/db/src/crawl-jobs.ts); the SEO room's competitor rows now can too,
// behind seo_competitor_audit (default off).
//
// THE SAME CRAWL AS THE CRAWL API'S, ON PURPOSE. The crawler is asked exactly what startUrlCrawl asks it — robots.txt
// obeyed, no model calls, sign-in paths skipped, every stored row counted against the cap — and the run is written
// as a crawl_jobs row, so it is charged by the same trigger (0331: pages off the same monthly allowance as a crawl of
// the site itself), blocks and is blocked by any other crawl (seo-crawl-guard.mjs), and reads in cvl_crawl_status as
// any API crawl does. An .mjs cannot import that file; apps/web/tests/s52-competitor-audit.test.ts pins the two bodies equal.
//
// NEVER THE SITE'S OWN AUDIT. A crawl_jobs row is not a seo_audit_runs row: the to-dos chain, the score, alerts,
// "what changed" and Site audit read only the latter, so a competitor's findings cannot reach any of them.
import { randomUUID } from 'node:crypto';
import { spiderCall, hasSpiderCredentials, SKIP_PATH_PATTERNS, spiderStatus, spiderRowsPage, rowQuery } from './seo-spider-client.mjs';
import { storeCrawlSummary } from './seo-native-summary.mjs';
import { indexabilityOf } from './seo-export-sheets.mjs';
import { bigCrawlRefusal, crawlRunningRefusal } from './seo-crawl-guard.mjs';
import { crawlSeconds } from './seo-crawl-defaults.mjs';

export const COMPETITOR_AUDIT_FLAG = 'seo_competitor_audit';
/** CRAWL_API_CAPS.maxPagesPerCrawl (crawl-jobs.ts) and crawl_jobs' own check (0235, CVL-872 0585: 5,000). */
export const COMPETITOR_MAX_PAGES = 5_000;
const PRIVATE_SUFFIXES = ['.local', '.internal', '.localhost', '.lan', '.home', '.corp', '.intranet']; // crawl-jobs.ts
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bare = (h) => String(h ?? '').toLowerCase().replace(/^www\./, '');

async function flagOn(ctx) {
  try { return ctx.isFlagOn ? await ctx.isFlagOn(ctx.pool, COMPETITOR_AUDIT_FLAG) : false; } catch { return false; }
}

/** The competitor's public host from a row's domain (or an address), or null: never an IP, a single label or a private name. */
export function competitorHost(raw) {
  let host = String(raw ?? '').trim().toLowerCase();
  if (!host) return null;
  try {
    const u = new URL(/^https?:\/\//.test(host) ? host : `https://${host}`);
    if (u.username || u.password) return null; // refused, as checkTargetUrl does
    host = u.hostname;
  } catch { return null; }
  host = host.replace(/\.$/, '');
  if (!HOST_RE.test(host) || PRIVATE_SUFFIXES.some((s) => host.endsWith(s))) return null;
  return host;
}

/** What the crawler is sent — startUrlCrawl's body for a full crawl, default render, no depth. */
export function competitorCrawlBody(url, maxPages) {
  // CVL-872: a crawl over 500 pages stops at 8 hours; a smaller one is sent as it always was.
  return { url, config: { maxPages, ...(crawlSeconds(maxPages) ? { maxSeconds: crawlSeconds(maxPages) } : {}), respectRobots: true, skipModelCalls: true, excludePatterns: [...SKIP_PATH_PATTERNS], strictPageLimit: true } };
}

/** 0499: the free scan's body — the full crawl's, with no browser (the public scan's shape). */
export function freeScanBody(url, maxPages, lane = {}) {
  const b = competitorCrawlBody(url, maxPages);
  return { ...b, config: { ...b.config, render: 'never' }, ...lane };
}

/** The press: `{ status: 'started', crawlId, domain, maxPages }`, or a refusal with its reason. */
export async function startCompetitorAudit(ctx, ws, body) {
  const { pool } = ctx;
  // 403, not 404: an action that is off is still an action this server dispatches (seo-actions-smoke reads 404 as unknown).
  if (!(await flagOn(ctx))) return { _status: 403, status: 'refused', reason: 'Competitor audits are not turned on.' };
  const host = competitorHost(body?.domain);
  if (!host) return { _status: 400, status: 'refused', reason: 'That is not a public web address, so it cannot be crawled.' };
  const ownHost = competitorHost((await pool.query('select site_url from workspaces where id = $1', [ws])).rows[0]?.site_url);
  if (ownHost && bare(ownHost) === bare(host)) {
    return { _status: 409, status: 'refused', reason: 'That is this site. Its audit is on Site audit, with your to-dos and score.' };
  }
  // CVL-540: while SEO reports are on, a competitor audit is paid by the same rule, and a bad page limit is a 400.
  const { launchPaidCrawl, reportsOn } = await import('./seo-reports.mjs');
  if (await reportsOn(ctx)) {
    const asked = body?.max_pages == null || body.max_pages === '' ? 50 : Math.trunc(Number(body.max_pages));
    if (!(asked >= 1)) return { _status: 400, status: 'refused', reason: `Pages to read must be between 1 and ${COMPETITOR_MAX_PAGES}.` };
    return launchPaidCrawl(ctx, ws, host, Math.min(asked, COMPETITOR_MAX_PAGES), { door: 'audit' });
  }
  const maxPages = Math.min(Math.max(1, Math.trunc(Number(body?.max_pages) || 50)), COMPETITOR_MAX_PAGES);
  return launchCrawlJob(ctx, ws, host, maxPages);
}

/** CVL-540: the crawl itself, shared by the competitor audit and SEO reports — crawl_jobs row, lock, crawler start. */
export async function launchCrawlJob(ctx, ws, host, maxPages, precheck = null, { freeScan = false } = {}) {
  const { pool, env } = ctx;
  if (!hasSpiderCredentials(env)) return { _status: 503, status: 'refused', reason: 'The crawler is not configured on this deployment, so nothing was crawled.' };
  const url = `https://${host}/`;
  // As startUrlCrawl: one transaction holding the workspace's crawl lock around the running check, the start and the
  // row, so two presses cannot both start, and a row that fails to write leaves no run counted nowhere.
  // CVL-461 S16 (seo_queue_lanes): a rival's crawl waits behind the owner's own. Read before the lock: a flag read
  // inside the transaction would wait on the one connection a serverless pool has.
  const lane = (ctx.isFlagOn ? await ctx.isFlagOn(ctx.pool, 'seo_queue_lanes').catch(() => false) : false) ? { lane: 'background' } : {};
  // CVL-872 (Q-872-big3 A): a crawl over 500 pages waits while the crawler runs its share of big ones. Before the lock.
  const big = await bigCrawlRefusal(pool, env, maxPages);
  if (big) return big;
  const out = await inTransaction(pool, async (tx) => {
    await tx.query(`select pg_advisory_xact_lock(hashtext('crawl_jobs:' || $1))`, [ws]);
    const running = await crawlRunningRefusal(tx, ws);
    if (running) return running;
    const refused = precheck ? await precheck(tx, ws) : null;
    if (refused) return refused;
    let runId;
    try {
      const json = await spiderCall(env, '/api/crawl/start', { method: 'POST', ws, origin: 'api', body: freeScan ? freeScanBody(url, maxPages, lane) : { ...competitorCrawlBody(url, maxPages), ...lane }, timeoutMs: 30_000 });
      runId = typeof json?.runId === 'string' && json.runId ? json.runId : null;
    } catch (error) {
      return { _status: 502, status: 'refused', reason: `The crawler did not accept this crawl: ${error?.message ?? 'no answer'}` };
    }
    if (!runId) return { _status: 502, status: 'refused', reason: 'The crawler did not accept this crawl.' };
    const id = randomUUID();
    await tx.query(
      `insert into crawl_jobs (id, workspace_id, token_id, run_id, url, max_pages, mode, render, free_scan) values ($1, $2, null, $3, $4, $5, 'full', $6, $7)`,
      [id, ws, runId, url, maxPages, freeScan ? 'never' : 'auto', freeScan],
    );
    return { status: 'started', crawlId: id, domain: host, maxPages };
  });
  if (out.status === 'started') ctx.bust?.(ws);
  return out;
}

/** `fn` on one connection inside BEGIN/COMMIT (a pg Pool); a single-connection pool (the tests' pglite) runs it as is. */
async function inTransaction(pool, fn) {
  if (typeof pool.connect !== 'function') {
    await pool.query('begin');
    try { const r = await fn(pool); await pool.query('commit'); return r; } catch (e) { await pool.query('rollback').catch(() => {}); throw e; }
  }
  const client = await pool.connect();
  let broken;
  try {
    await client.query('begin');
    const r = await fn(client);
    await client.query('commit');
    return r;
  } catch (e) {
    await client.query('rollback').catch((err) => { broken = err; });
    throw e;
  } finally {
    client.release(broken);
  }
}

export const JOB_SQL = `select id, run_id, url, max_pages, status, pages_crawled, reason,
    to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at,
    to_char(finished_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as finished_at
  from crawl_jobs where workspace_id = $1`;
export const view = (j) => ({ crawlId: j.id, domain: competitorHost(j.url), status: j.status, maxPages: j.max_pages,
  pagesCrawled: j.pages_crawled ?? null, startedAt: j.created_at, finishedAt: j.finished_at, reason: j.reason ?? null });

/** The newest audit of each host this workspace crawled (any door), by bare host: what the competitor rows show. */
export async function readCompetitorAudits(pool, ws) {
  const { rows } = await pool.query(`${JOB_SQL} and mode = 'full' order by created_at desc limit 100`, [ws]);
  const out = {};
  for (const j of rows) { const h = bare(competitorHost(j.url)); if (h && !out[h]) out[h] = view(j); }
  return out;
}

/** A running row asked of the crawler and written down, as refreshCrawlJob (crawl-jobs.ts) does. */
export async function refresh(pool, env, ws, j) {
  if (j.status !== 'running') return j;
  let run;
  let metering = null;
  try {
    const json = await spiderCall(env, `/api/crawl/runs/${encodeURIComponent(j.run_id)}`, { ws, timeoutMs: 15_000 });
    run = json?.run;
    metering = json?.metering ?? null;
  } catch (error) {
    if (error?.status !== 404) return j;
    run = { status: 'failed', pagesCrawled: j.pages_crawled ?? 0, summary: 'the crawler no longer holds this run' };
  }
  const s = String(run?.status ?? 'running');
  const status = s === 'done' ? 'done' : s === 'cancelled' ? 'cancelled' : s === 'failed' || s === 'interrupted' ? 'failed' : 'running';
  const pages = Number.isFinite(Number(run?.pagesCrawled)) ? Number(run.pagesCrawled) : null;
  const ok = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const bytes = status !== 'running' && ok(metering?.bytes) ? Math.round(metering.bytes) : null;
  const cpu = status !== 'running' && ok(metering?.cpuSeconds) ? metering.cpuSeconds : null;
  const { rows } = await pool.query(
    `update crawl_jobs set status = $3, pages_crawled = $4,
            finished_at = case when $3 <> 'running' then coalesce(finished_at, now()) else null end,
            reason = case when $3 in ('failed', 'cancelled') then $5 else reason end,
            bytes_fetched = coalesce($6::bigint, bytes_fetched), cpu_seconds = coalesce($7::numeric, cpu_seconds)
      where id = $1 and workspace_id = $2
      returning id, run_id, url, max_pages, status, pages_crawled, reason,
        to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at,
        to_char(finished_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as finished_at`,
    [j.id, ws, status, pages, status === 'failed' ? (run?.summary ?? 'the crawl did not finish') : null, bytes, cpu],
  );
  return rows[0] ?? j;
}

// CVL-616: a done run's stored findings, never its link graph (a copy stored with one still ships without it).
const SUMMARY_SQL = `select summary - 'links' as summary from crawl_jobs where id = $1 and workspace_id = $2`;
/** CVL-616: the crawler did not answer for a done run's findings (SEO_REPORTS.crawlerQuiet, the same words). */
export const CRAWLER_QUIET = 'The crawler did not answer just now. Try again shortly.';

/** One audit: where it stands, and once done the crawler's own findings — the shape Site audit's list reads. */
export async function readCompetitorAudit(ctx, ws, crawlId) {
  if (!(await flagOn(ctx))) return { _status: 404, error: 'Competitor audits are not turned on.' };
  return readCrawlJob(ctx, ws, crawlId);
}

/** CVL-540: one crawl_jobs run of this workspace, refreshed, with the crawler's findings once done. No flag. */
export async function readCrawlJob(ctx, ws, crawlId) {
  if (!UUID_RE.test(String(crawlId ?? ''))) return { _status: 404, error: 'No audit with that id.' };
  const [row] = (await ctx.pool.query(`${JOB_SQL} and id = $2`, [ws, crawlId])).rows;
  if (!row) return { _status: 404, error: 'No audit with that id.' };
  const job = await refresh(ctx.pool, ctx.env, ws, row);
  if (job.status !== 'done') return { audit: view(job), summary: null };
  // CVL-616: a done run opens from its stored findings, with no crawler call. The open that sees it done (or the
  // first open of one done before this) asks the crawler once and stores them; the reports list never does (review
  // #1795). One the crawler has since dropped can only be crawled again.
  const kept = async () => (await ctx.pool.query(SUMMARY_SQL, [job.id, ws])).rows[0]?.summary ?? null;
  let summary = await kept();
  if (!summary) {
    let status;
    try {
      status = await spiderStatus(ctx.env, { ws, runId: job.run_id });
    } catch (error) {
      if (error?.status === 404) return { audit: view(job), summary: null, gone: true };
      return { audit: view(job), summary: null, note: CRAWLER_QUIET };
    }
    // A write that failed is logged by the store, and this open answers from what the crawler sent.
    const read = await storeCrawlSummary((sql, params) => ctx.pool.query(sql, params), ws, job.id, status);
    summary = (await kept()) ?? (({ links: _graph, ...rest }) => rest)(read);
  }
  return { audit: view(job), summary: await trustShown(ctx, summary) };
}

/** CVL-461 S25 (seo_trust_line, default off): no surface says a "how sure" line while it is off, as the room's poll. */
async function trustShown(ctx, summary) {
  if (!summary?.crawler?.realPages || (await Promise.resolve(ctx.isFlagOn?.(ctx.pool, 'seo_trust_line')).catch(() => false))) return summary;
  const { realPages: _off, ...crawler } = summary.crawler;
  return { ...summary, crawler };
}

/** CVL-616: pages a report's Pages tab reads at a time. */
export const REPORT_PAGES_PAGE = 100;
const pageRow = (r) => ({ url: r?.url ?? null, status: Number.isFinite(r?.statusCode) ? r.statusCode : null, indexable: indexabilityOf(r), title: r?.title ?? null });

/** CVL-616: one page of a done run's pages, from the crawler (the rows stay there, as the room's do since S50): the
 *  address, its answer, whether it can be indexed, its title. `gone` once the crawler has dropped the run. */
export async function readCrawlJobPages(ctx, ws, crawlId, after = null) {
  if (!UUID_RE.test(String(crawlId ?? ''))) return { _status: 404, error: 'No audit with that id.' };
  const [row] = (await ctx.pool.query(`${JOB_SQL} and id = $2`, [ws, crawlId])).rows;
  if (!row || row.status !== 'done') return { _status: 404, error: 'No audit with that id.' };
  const asked = rowQuery({ documents: '1', limit: String(REPORT_PAGES_PAGE), ...(after ? { after } : {}) });
  if (asked.error) return { _status: 400, error: 'No such page of pages.' };
  try {
    const page = await spiderRowsPage(ctx.env, { ws, runId: row.run_id, query: asked.query });
    return { pages: (Array.isArray(page?.rows) ? page.rows : []).map(pageRow), next: page?.next ?? null };
  } catch (error) {
    if (error?.status === 404) return { pages: [], next: null, gone: true };
    return { _status: 502, error: 'The crawler did not answer for the pages just now.' };
  }
}
