// SEO WAVE 4, UNIT E — THE SITE-WIDE SPEED TABLE'S DOOR (migration 0232).
//
//   GET  /seo/speed?ws=<id>             -> what is stored: every tested page's latest
//                                          phone and computer result, the latest batch
//                                          and the day's cap. Never asks Google.
//   POST /seo/speed?ws=<id> { top: N }  -> queue Google's speed test on the top N
//                                          pages of the latest finished crawl, both
//                                          devices. Answers at once; the tests run
//                                          in the `seo-speed` cron (seo-speed-queue.mjs).
//
// WHICH PAGES ARE "THE TOP N". The pages of the latest finished crawl that
// answered 200 as a page, on that crawl's own host, ordered by the visits OUR
// tracker counted on each in the last 28 days (rollup_daily_paths, matched on
// the path as page-impact.js matches it). Pages without a visit counted follow
// in crawl order, and a site with no visits counted at all is crawl order
// throughout — the batch keeps which (`basis`) and the screen says it.
//
// FREE, AND STILL BOUNDED. Google's PageSpeed API costs nothing; its quota is
// shared by every workspace. So: one open batch per workspace (409 while one
// runs), SPEED_PAGES_PER_DAY pages a workspace may queue per UTC day (429 past
// it, or fewer pages queued with the reason), and R3's 30 tests an hour, which
// the cron spends. One crawler request (at most ROWS_PAGE_MAX rows) and two
// statements per press; nothing here waits on Google.
//
// WHO. Any member reads; queueing takes the right the room's other free actions
// take (`experiments`), as /seo/context does.

import { nextUtcMidnight, siteZone } from './site-clock.mjs';
import { hostOf, pageOnSite, LIGHTHOUSE_PER_HOUR } from './seo-audit-lighthouse.mjs';
import { readJsonBody } from './seo-guards.mjs';
import { ROWS_PAGE_MAX, hasSpiderCredentials, spiderRowsPage } from './seo-spider-client.mjs';
import { FULL_CRAWL_SQL } from './seo-full-crawl.mjs'; // CVL-388 S3
// CVL-463 (#28): every SEO JSON writer leaves scrubbed like the room's (seo-money-scrub.mjs).
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';

/** What the owner may ask for in one press. */
export const SPEED_TOP_CHOICES = Object.freeze([10, 25]);
/** Pages one workspace may queue per UTC day (each is two tests: phone and computer). */
export const SPEED_PAGES_PER_DAY = 50;
/** The most result rows one read answers: 500 pages, both devices (well under 2 MB). */
export const SPEED_READ_MAX = 1_000;
/** The tracker's window for "most visited", the room's own 28 days. */
export const VISIT_DAYS = 28;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SPEED_REASONS = Object.freeze({
  notMigrated: 'The speed table needs a database change that has not been applied yet, so nothing is stored or queued.',
  noCrawl: 'There is no finished crawl of this site yet, so there are no pages to test. Crawl the site first.',
  noPages: 'The latest crawl has no page that answered normally, so there is nothing to test.',
  running: 'A batch of speed tests is still running for this site. It has to finish before another one is queued.',
  capped: `This site has queued ${SPEED_PAGES_PER_DAY} pages for speed tests today, the most it can in a day. Nothing was queued.`, // S2-1: the route adds when it starts again, on the site's clock
  crawler: 'The crawler did not hand back the crawl’s pages just now, so nothing was queued. Nothing about the site was concluded from that.',
  badTop: `Choose how many pages to test: ${SPEED_TOP_CHOICES.join(' or ')}.`,
});

const iso = (v) => (v instanceof Date ? v.toISOString() : v == null ? null : new Date(v).toISOString());
const num = (v) => (v == null ? null : Number(v));
const missingTable = (error) => error?.code === '42P01';

/** The tracker's path for a crawled address — page-impact.js's one rule: no trailing slash, except the root. */
export function pathKey(url) {
  try {
    const p = new URL(url).pathname;
    return p.length > 1 ? p.replace(/\/+$/, '') || '/' : p;
  } catch {
    return null;
  }
}

/** One stored row in the screen's shape. */
export function resultOf(r) {
  return {
    url: r.url,
    strategy: r.strategy,
    measuredAt: iso(r.measured_at),
    finalUrl: r.final_url ?? null,
    scores: { performance: num(r.performance), accessibility: num(r.accessibility), bestPractices: num(r.best_practices), seo: num(r.seo) },
    lab: { lcpMs: num(r.lcp_ms), cls: num(r.cls), tbtMs: num(r.tbt_ms), ttfbMs: num(r.ttfb_ms), fcpMs: num(r.fcp_ms) },
    field: { lcpMs: num(r.field_lcp_ms), inpMs: num(r.field_inp_ms), cls: num(r.field_cls), reason: r.field_reason ?? null, readAt: iso(r.field_read_at) },
  };
}

/**
 * The top `n` pages of a crawl's rows: 200 documents on the crawl's host,
 * de-duplicated, ordered by visits (desc) then crawl order. Pure.
 *
 * @param rows   the crawl's rows, in crawl order
 * @param visits Map path -> sessions (only paths the tracker counted)
 */
export function topPages(rows, { siteHost, visits, n }) {
  const seen = new Set();
  const pages = [];
  for (const r of rows ?? []) {
    if (r?.resourceType !== 'document' || r?.statusCode !== 200) continue;
    const url = pageOnSite(r.url, siteHost);
    if (!url) continue;
    // One page whichever host spelling the crawl met first: `www.` folded, as the site check folds it.
    const u = new URL(url);
    const same = `${u.hostname.replace(/^www./, '')}${u.pathname}${u.search}`;
    if (seen.has(same)) continue;
    seen.add(same);
    pages.push({ url, order: pages.length, sessions: visits.get(pathKey(url)) ?? 0 });
  }
  pages.sort((a, b) => b.sessions - a.sessions || a.order - b.order);
  const basis = pages.some((p) => p.sessions > 0) ? 'visits' : 'crawl';
  return { basis, candidates: pages.length, pages: pages.slice(0, n).map((p) => p.url) };
}

const LATEST_CRAWL_SQL = `
  select id, task_id, provider, summary -> 'run' ->> 'startUrl' as start_url, finished_at,
         case when jsonb_typeof(pages) = 'array' and summary ->> 'contract' = 'native-1' then pages end as blob
    from seo_audit_runs
   where workspace_id = $1 and ${FULL_CRAWL_SQL}
   order by started_at desc limit 1`;

const QUEUED_TODAY_SQL = `
  select coalesce(sum(pages), 0)::int as n from seo_speed_batches
   where workspace_id = $1 and requested_at >= date_trunc('day', now(), 'UTC')`;

/** deps: { pool, env, requireRole } — the server's own pool, env and role gate. */
export function createSpeedRoutes({ pool, env, requireRole }) {
  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
  };

  async function read(ws) {
    const [results, batch, today, crawl] = await Promise.all([
      pool.query(
        `select * from seo_speed_results where workspace_id = $1 order by updated_at desc limit ${SPEED_READ_MAX}`, [ws]),
      pool.query(
        `select b.id, b.status, b.pages, b.basis, b.requested_at, b.finished_at,
                (select count(*) filter (where i.status in ('pending', 'running'))::int from seo_speed_items i where i.batch_id = b.id) as open,
                (select count(*) filter (where i.status = 'done')::int from seo_speed_items i where i.batch_id = b.id) as done,
                (select coalesce(json_agg(json_build_object('url', i.url, 'strategy', i.strategy, 'reason', i.reason) order by i.position, i.strategy desc), '[]'::json)
                   from seo_speed_items i where i.batch_id = b.id and i.status = 'failed') as failed
           from seo_speed_batches b where b.workspace_id = $1 order by b.requested_at desc limit 1`, [ws]),
      pool.query(QUEUED_TODAY_SQL, [ws]),
      pool.query(`select id, summary -> 'run' ->> 'startUrl' as start_url, finished_at from seo_audit_runs
                   where workspace_id = $1 and ${FULL_CRAWL_SQL} order by started_at desc limit 1`, [ws]),
    ]);
    const b = batch.rows[0];
    const c = crawl.rows[0];
    return {
      results: results.rows.map(resultOf),
      batch: b ? {
        id: b.id, status: b.status, pages: Number(b.pages), basis: b.basis, requestedAt: iso(b.requested_at),
        finishedAt: iso(b.finished_at), open: Number(b.open ?? 0), done: Number(b.done ?? 0), failed: b.failed ?? [],
      } : null,
      crawl: c ? { id: c.id, startUrl: c.start_url ?? null, finishedAt: iso(c.finished_at) } : null,
      cap: { choices: SPEED_TOP_CHOICES, pagesPerDay: SPEED_PAGES_PER_DAY, queuedToday: Number(today.rows[0]?.n ?? 0), testsPerHour: LIGHTHOUSE_PER_HOUR },
    };
  }

  /** The crawl's rows in crawl order: the stored blob, or one page of 200 documents from the crawler. */
  async function crawlPages(ws, run) {
    if (Array.isArray(run.blob)) return run.blob;
    if (run.provider !== 'spider' || !run.task_id || !hasSpiderCredentials(env)) return null;
    const query = new URLSearchParams({ documents: '1', status: '200', limit: String(ROWS_PAGE_MAX) });
    const page = await spiderRowsPage(env, { ws, runId: run.task_id, query });
    return Array.isArray(page?.rows) ? page.rows : [];
  }

  async function queue(ws, top, userId) {
    const { rows: [run] } = await pool.query(LATEST_CRAWL_SQL, [ws]);
    if (!run) return [409, { error: 'no_crawl', reason: SPEED_REASONS.noCrawl }];
    const { rows: open } = await pool.query(`select 1 from seo_speed_batches where workspace_id = $1 and status = 'queued'`, [ws]);
    if (open.length) return [409, { error: 'running', reason: SPEED_REASONS.running }];
    const used = Number((await pool.query(QUEUED_TODAY_SQL, [ws])).rows[0]?.n ?? 0);
    const room = SPEED_PAGES_PER_DAY - used;
    if (room <= 0) return [429, { error: 'capped', reason: `${SPEED_REASONS.capped} The limit starts again at ${nextUtcMidnight(await siteZone(pool, ws))}.` }];

    let rows;
    try {
      rows = await crawlPages(ws, run);
    } catch {
      return [502, { error: 'crawler_unavailable', reason: SPEED_REASONS.crawler }];
    }
    if (rows === null) return [502, { error: 'crawler_unavailable', reason: SPEED_REASONS.crawler }];
    const siteHost = hostOf(run.start_url);
    // Each key and its trailing-slash twin: the tracker keeps raw paths, and both are one page (page-impact.js).
    const keys = [...new Set(rows.map((r) => (typeof r?.url === 'string' ? pathKey(r.url) : null)).filter(Boolean))];
    const paths = keys.flatMap((k) => (k === '/' ? [k] : [k, `${k}/`]));
    const { rows: counted } = await pool.query(
      `select path, sum(sessions)::int as sessions from rollup_daily_paths
        where workspace_id = $1 and day between current_date - ${VISIT_DAYS} and current_date - 1 and path = any($2::text[])
        group by path`,
      [ws, paths],
    );
    const visits = new Map();
    for (const r of counted) {
      const k = pathKey(`https://x${r.path}`) ?? r.path;
      visits.set(k, (visits.get(k) ?? 0) + Number(r.sessions ?? 0));
    }
    const picked = topPages(rows, { siteHost, visits, n: Math.min(top, room) });
    if (picked.pages.length === 0) return [409, { error: 'no_pages', reason: SPEED_REASONS.noPages }];

    try {
      const { rows: [batch] } = await pool.query(
        `with b as (
           insert into seo_speed_batches (workspace_id, run_id, pages, basis, requested_by)
           values ($1, $2, $3, $4, $5) returning id, requested_at)
         , i as (
           insert into seo_speed_items (batch_id, workspace_id, position, url, strategy)
           select b.id, $1, p.ord, p.url, s.strategy
             from b, unnest($6::text[]) with ordinality as p(url, ord), (values ('mobile'), ('desktop')) as s(strategy)
           returning 1)
         select b.id, b.requested_at, (select count(*)::int from i) as items from b`,
        [ws, run.id, picked.pages.length, picked.basis, UUID_RE.test(String(userId ?? '')) ? userId : null, picked.pages],
      );
      return [200, {
        batch: { id: batch.id, pages: picked.pages.length, tests: Number(batch.items), basis: picked.basis, requestedAt: iso(batch.requested_at) },
        asked: top,
        // Fewer than asked, and why: the day's cap, or a crawl with fewer pages.
        short: picked.pages.length < top ? (room < top && picked.candidates > room ? 'cap' : 'pages') : null,
      }];
    } catch (error) {
      if (error?.code === '23505') return [409, { error: 'running', reason: SPEED_REASONS.running }];
      throw error;
    }
  }

  return async function handleSpeed(req, res, ws) {
    if (!UUID_RE.test(ws)) return json(res, 400, { error: 'bad_workspace' });
    if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });
    const authz = await requireRole(req, ws, req.method === 'GET' ? 'member' : 'experiments');
    if (!authz.ok) return json(res, authz.status, { error: authz.error });
    try {
      if (req.method === 'GET') return json(res, 200, await read(ws));
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return json(res, 400, { error: 'bad_body' });
      }
      const top = Number(body?.top);
      if (!SPEED_TOP_CHOICES.includes(top)) return json(res, 400, { error: 'bad_top', reason: SPEED_REASONS.badTop });
      const [status, answer] = await queue(ws, top, authz.account?.userId ?? null);
      return json(res, status, answer);
    } catch (error) {
      if (missingTable(error)) return json(res, 503, { error: 'not_migrated', reason: SPEED_REASONS.notMigrated });
      throw error;
    }
  };
}
