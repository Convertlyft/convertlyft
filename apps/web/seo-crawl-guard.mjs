// [removed when published: a note that named a real site or a private business detail]
// two). A crawl still running for this workspace refuses the next one — the
// button, a second tab, the schedule, an agent. CRAWL_RUNNING_HOURS (CVL-872: 24,
// the longest a big crawl can run) bounds a row the poller never closed, so a
// stuck run cannot block crawling for good.
//
// 0245/0259: also refused when the account is suspended or today's platform
// ceiling is spent. Pages are charged when the run finishes; credits never
// block (CVL-448).
//
// S6 (D8, 2026-10-09) — WHICHEVER DOOR STARTED IT. A crawl the crawl API holds
// (crawl_jobs, `running`) counts too. The same rule as
// RUNNING_CRAWL_SQL in packages/db/src/spider-crawl.ts — an .mjs cannot import
// that file — pinned by tests/seo-crawl-one-at-a-time.test.ts.

import { siteClock, siteZone } from './site-clock.mjs';
import { spendBlock } from './seo-guards.mjs';
import { BIG_CRAWL, BIG_CRAWLS_RUNNING_SQL, CRAWL_RUNNING_HOURS, bigCrawlBusyReason, bigCrawlsAtOnce, bigCrawlsUnread } from './seo-crawl-defaults.mjs';

export const RUNNING_CRAWL_SQL = `
  select door, started_at from (
    select 'api' as door, created_at as started_at from crawl_jobs
     where workspace_id = $1 and status = 'running' and created_at > now() - interval '${CRAWL_RUNNING_HOURS} hours'
    union all
    select 'site' as door, started_at from seo_audit_runs s
     where workspace_id = $1 and provider = 'spider' and status = 'posted' and started_at > now() - interval '${CRAWL_RUNNING_HOURS} hours'
       and coalesce(task_id, '') not like 'recheck-%' -- CVL-461 S9: a re-check press is not a crawl of the site
       -- PT11 (0318): the page-types job's own list crawl of visited addresses holds no one back.
       and not exists (select 1 from page_type_crawl_asks a where a.workspace_id = $1 and a.run_id = s.task_id)
  ) r order by started_at desc limit 1`;

/**
 * The refusal for `run-audit` while a crawl is running, or null.
 * @returns {Promise<null | { _status: number, status: string, reason: string, note?: undefined }>}
 */
export async function crawlRunningRefusal(pool, ws) {
  const blocked = await spendBlock(pool, ws);
  if (blocked) return { _status: 402, status: 'blocked', reason: blocked.reason };
  const { rows } = await pool.query(RUNNING_CRAWL_SQL, [ws]);
  if (!rows?.[0]) return null;
  const at = siteClock(rows[0].started_at, await siteZone(pool, ws)); // S2-1: the site's clock, its zone named
  return {
    _status: 409,
    status: 'running',
    reason: rows[0].door === 'api'
      ? `A crawl is already running (started ${at}) — one at a time. It was started through the crawl API.`
      : `A crawl is already running (started ${at}). It shows live on Site audit.`,
  };
}

/**
 * CVL-872 (Q-872-big3 A): the refusal for a crawl over BIG_CRAWL.over pages while SEO_BIG_CRAWLS_AT_ONCE big crawls
 * run on the crawler (every door's, 0585), or null. An unread count never holds a crawl back (bigCrawlsUnread).
 * ponytail: a count, not a lock, so two presses in the same instant can both pass; a global advisory lock if that matters.
 * @returns {Promise<null | { _status: number, status: string, reason: string, note?: undefined }>}
 */
export async function bigCrawlRefusal(pool, env, maxPages) {
  if (!(Number(maxPages) > BIG_CRAWL.over)) return null;
  const running = await pool.query(BIG_CRAWLS_RUNNING_SQL).then((r) => Number(r?.rows?.[0]?.running ?? 0), bigCrawlsUnread);
  return running >= bigCrawlsAtOnce(env) ? { _status: 429, status: 'refused', reason: bigCrawlBusyReason(running) } : null;
}

// CVL-872 (owner Q-872cap, term 2, 2026-11-11) — THE SCHEDULE NEVER COSTS CREDITS. The scheduled crawl (daily, weekly,
// monthly) reads at most what is left of the account's pages this month: the smaller of the site's number and that.
// Nothing left skips it, and so does no allowance on file (the meter would charge every page). While another crawl
// of the account that will count pages is still running (another site's, an agent's), it waits for a later sweep,
// so two crawls never spend the same pages: a site crawl or a list crawl (run-list-audit, up to 500 addresses; pages
// are counted only once a crawl finishes, so a running one is not in "left"). The same doors and bounds as
// RUNNING_CRAWL_SQL; a free crawl (a kept scan's, counts_against_quota false) holds nothing. A crawl started by hand is not held here: it shows its quote
// first. Left is the one-argument cvl_account_pages_left, which reads the database's switch as the meter does (0353).
export const ACCOUNT_COUNTING_CRAWL_SQL = `
  exists (select 1 from crawl_jobs j join workspaces o on o.id = j.workspace_id
           where o.billing_account_id = w.billing_account_id and j.status = 'running' and not j.free_scan
             and j.created_at > now() - interval '${CRAWL_RUNNING_HOURS} hours')
  or exists (select 1 from seo_audit_runs s join workspaces o on o.id = s.workspace_id
              where o.billing_account_id = w.billing_account_id and s.provider = 'spider'
                and s.status = 'posted' and coalesce(s.counts_against_quota, true)
                and s.started_at > now() - interval '${CRAWL_RUNNING_HOURS} hours' and coalesce(s.task_id, '') not like 'recheck-%')`;

/**
 * The pages the scheduled crawl of `ws` may read now, or why it does not start this sweep.
 * @returns {Promise<{ pages: number, skip?: undefined } | { pages?: undefined, skip: 'no-pages' | 'busy' }>}
 */
export async function scheduledCrawlPages(pool, ws, setting) {
  const { rows } = await pool.query(
    `select public.cvl_account_pages_left(w.billing_account_id)::int as pages_left, (${ACCOUNT_COUNTING_CRAWL_SQL}) as busy
       from workspaces w where w.id = $1`, [ws]);
  if (rows?.[0]?.busy) return { skip: 'busy' };
  const pages = Math.min(Number(setting), Number(rows?.[0]?.pages_left ?? 0));
  return pages > 0 ? { pages } : { skip: 'no-pages' };
}
