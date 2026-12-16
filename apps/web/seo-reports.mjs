// CVL-540 — SEO REPORTS (owner, 2026-10-27): type any website, get the full SEO report, pay with credits.
// Behind seo_reports (default off). One credit a crawled page, out of the account's one credit balance; the
// crawl is the competitor audit's (crawl_jobs, charged by the 0331 trigger on the pages actually read, so the
// plan's free monthly pages stay free). The new rule, for every crawl of any site while the flag is on (reports,
// competitor audits, the API's cvl_crawl_start): it starts only when credits + free pages left − pages held by
// running crawls on the ACCOUNT cover its page limit, checked under the account's lock.
import { competitorHost, launchCrawlJob, readCrawlJob, readCrawlJobPages, refresh, view, JOB_SQL, COMPETITOR_MAX_PAGES } from './seo-competitor-audit.mjs';

export const SEO_REPORTS_FLAG = 'seo_reports';
export const REPORT_DEFAULT_PAGES = 100;
export const REPORT_MAX_PAGES = COMPETITOR_MAX_PAGES;
/** CREDITS_PER_CRAWLED_PAGE and TOPUP_CREDITS_PER_PACK (packages/db/src/plans.ts): what the trigger charges and what
 *  the webhook grants for one pack. apps/web/tests/cvl540-seo-reports.test.ts pins both. */
export const REPORT_CREDITS_PER_PAGE = 1;
export const REPORT_PACK_CREDITS = 5000;
/** CRAWL_CREDITS_SQL (packages/db/src/crawl-jobs.ts), the same text: balance, free pages left, pages held by running crawls. */
export const CRAWL_CREDITS_SQL = `select w.billing_account_id::text as acct,
    coalesce((select sum(l.amount) from public.credit_ledger l where l.billing_account_id = w.billing_account_id), 0)::text as balance,
    coalesce(public.cvl_account_pages_left(w.billing_account_id), 0)::text as pages_left,
    (coalesce((select sum(greatest(0, j.max_pages - coalesce(j.pages_crawled, 0))) from public.crawl_jobs j
       join public.workspaces o on o.id = j.workspace_id
      where o.billing_account_id = w.billing_account_id and j.status = 'running' and not j.free_scan), 0)
     + coalesce((select count(*) * 500 from public.seo_audit_runs s join public.workspaces o on o.id = s.workspace_id
      where o.billing_account_id = w.billing_account_id and s.provider = 'spider' and s.status = 'posted'
        and s.started_at > now() - interval '3 hours'), 0))::text as held
  from public.workspaces w where w.id = $1`;
// The pack's price: the account's pinned price book version, the one checkout charges (price-book-routes.ts).
// CVL-872: the SEO room's Buy more pages reads it too (seo-room-dashboard.mjs readRoom).
export const PACK_SQL = `select v.version, v.pack_usd from public.workspaces w
  join public.price_book_versions v on v.version = public.cvl_account_price_version(w.billing_account_id) where w.id = $1`;

export const reportsOn = (ctx) => flagOn(ctx);
async function flagOn(ctx) {
  try { return ctx.isFlagOn ? await ctx.isFlagOn(ctx.pool, SEO_REPORTS_FLAG) : false; } catch { return false; }
}

const nums = (r) => ({ balance: Number(r?.balance ?? 0), pagesLeft: Number(r?.pages_left ?? 0), held: Number(r?.held ?? 0) });
const fmt = (x) => x.toLocaleString('en-US');
/** creditsShortReason (crawl-jobs.ts), the same sentence. */
export function creditsShortReason(pages, balance, pagesLeft, held) {
  return `This can read up to ${fmt(pages)} pages, at 1 credit a page after your free pages. You have ${fmt(balance)} credits`
    + `${pagesLeft > 0 ? ` and ${fmt(pagesLeft)} free pages left this month` : ''}`
    + `${held > 0 ? `, and crawls still running may use ${fmt(held)} of them` : ''}. Buy credits or lower the page limit.`;
}

/** crawlCreditsShort (crawl-jobs.ts): null when the account covers `pages`, else a 402. Takes the account's lock. */
export async function crawlCreditsShort(tx, ws, pages) {
  const [r] = (await tx.query(CRAWL_CREDITS_SQL, [ws])).rows;
  if (!r?.acct) return null;
  await tx.query(`select pg_advisory_xact_lock(hashtext('crawl_credits:' || $1))`, [r.acct]);
  const n = nums((await tx.query(CRAWL_CREDITS_SQL, [ws])).rows[0]);
  if (n.balance + n.pagesLeft - n.held >= pages) return null;
  return { _status: 402, status: 'refused', ...n, need: pages, reason: creditsShortReason(pages, n.balance, n.pagesLeft, n.held) };
}

/** FREE_SCAN_PAGES and FREE_SCAN_REUSE_SQL (crawl-jobs.ts); PUBLIC_SCANS_PER_DAY and the scan counter
 *  (public-door-limits.ts: api_quota, credential 'public:scan', scope 'ws:<id>', a UTC day). Pinned by the test. */
export const FREE_SCAN_PAGES = 25;
export const PUBLIC_SCANS_PER_DAY = 25;
export const FREE_SCAN_REUSE_SQL = `select id, max_pages from public.crawl_jobs
  where workspace_id = $1 and free_scan and mode = 'full' and regexp_replace(regexp_replace(lower(split_part(split_part(url, '/', 3), ':', 1)), '^www\\.', ''), '\\.$', '') = $2
    and status in ('running', 'done') and created_at > now() - interval '24 hours'
  order by created_at desc limit 1`;
/** FREE_SCAN_CAPS_SQL and its two refusals (crawl-jobs.ts), the same text; pinned by the test. */
export const FREE_SCANS_PER_HOST_15_MIN = 3;
export const FREE_SCAN_CAPS_SQL = `select
    (select count(*) from public.crawl_jobs where free_scan and created_at > now() - interval '15 minutes'
       and regexp_replace(regexp_replace(lower(split_part(split_part(url, '/', 3), ':', 1)), '^www\\.', ''), '\\.$', '') = $1)::int as host_recent,
    (select count(*) from public.crawl_jobs where free_scan and created_at > now() - interval '1 hour')::int as global_recent`;
export const FREE_SCAN_DAY_REFUSAL = `You've used today's ${PUBLIC_SCANS_PER_DAY} free scans for this workspace. More at 00:00 UTC, or read more than ${FREE_SCAN_PAGES} pages.`;
export const FREE_SCAN_HOST_REFUSAL = `This site has had 3 free scans in the last 15 minutes. Try again in a few minutes, or read more than ${FREE_SCAN_PAGES} pages.`;
export const FREE_SCAN_BUSY_REFUSAL = `Free scans are busy right now. Try again within the hour, or read more than ${FREE_SCAN_PAGES} pages.`;
const freeScansPerHour = (env) => perHour({ ...process.env, ...env });
const perHour = (env) => { const n = Math.trunc(Number(env?.CVL_FREE_SCANS_PER_HOUR)); return n > 0 ? n : 120; };
const SCANS_USED_SQL = `select coalesce(sum(count), 0)::int as used from api_quota
  where credential = 'public:scan' and scope = $1 and bucket = 'day' and bucket_start = date_trunc('day', now())`;
const SCAN_SPEND_SQL = `insert into api_quota (credential, scope, bucket, bucket_start, count)
  values ('public:scan', $1, 'day', date_trunc('day', now()), 1)
  on conflict (credential, scope, bucket, bucket_start) do update set count = api_quota.count + 1`;

/** bareCrawlHost (crawl-jobs.ts): one bare host keys free-scan reuse and the caps. */
export const bareCrawlHost = (raw) => {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, '').replace(/\.$/, '') || null; } catch { return null; }
};
/** The competitor audit's refusal: the SEO room sells nothing, so it names no credits (D33). */
export const AUDIT_SHORT_REASON = "Your plan's pages and credits do not cover this audit. Buy credits or lower the page limit.";

/**
 * CVL-540 (owner, 2026-10-28) — a crawl of any site from the room (an SEO report, a competitor audit), paid by the
 * rule while seo_reports is on: any site, the workspace's own included, up to FREE_SCAN_PAGES pages is the free scan (the API's
 * [removed when published: a note that named a real site or a private business detail]
 * and CVL_FREE_SCANS_PER_HOUR across everyone, costs nothing); more is the plan's pages, then credits. Off: exactly
 * as before. crawl-jobs.ts crawlPayment is the same rule for the API's cvl_crawl_start.
 */
export async function launchPaidCrawl(ctx, ws, host, maxPages, { door = 'report' } = {}) {
  if (!(await flagOn(ctx))) return launchCrawlJob(ctx, ws, host, maxPages);
  const key = bareCrawlHost(host) ?? '';
  if (maxPages > FREE_SCAN_PAGES) {
    return launchCrawlJob(ctx, ws, host, maxPages, async (tx) => {
      const short = await crawlCreditsShort(tx, ws, maxPages);
      if (!short) return null;
      // The audit's refusal carries no balance (CVL-446 #7b): the SEO room shows none.
      return door === 'audit' ? { _status: 402, status: 'refused', reason: AUDIT_SHORT_REASON } : short;
    });
  }
  const [again] = (await ctx.pool.query(FREE_SCAN_REUSE_SQL, [ws, key])).rows;
  if (again) return { status: 'started', crawlId: again.id, domain: host, maxPages: Number(again.max_pages), free: true, reused: true };
  const used = Number((await ctx.pool.query(SCANS_USED_SQL, [`ws:${ws}`])).rows[0]?.used ?? 0);
  if (used >= PUBLIC_SCANS_PER_DAY) {
    return { _status: 429, status: 'refused', reason: FREE_SCAN_DAY_REFUSAL };
  }
  const out = await launchCrawlJob(ctx, ws, host, maxPages, async (tx) => {
    // The caps, under the site's lock so parallel starts cannot all pass (the hourly cap is checked, not locked).
    await tx.query(`select pg_advisory_xact_lock(hashtext('free_scan_host:' || $1))`, [key]);
    const caps = (await tx.query(FREE_SCAN_CAPS_SQL, [key])).rows[0];
    if (Number(caps?.host_recent ?? 0) >= FREE_SCANS_PER_HOST_15_MIN) return { _status: 429, status: 'refused', reason: FREE_SCAN_HOST_REFUSAL };
    if (Number(caps?.global_recent ?? 0) >= freeScansPerHour(ctx.env)) return { _status: 429, status: 'refused', reason: FREE_SCAN_BUSY_REFUSAL };
    return null;
  }, { freeScan: true });
  if (out.status === 'started') { await ctx.pool.query(SCAN_SPEND_SQL, [`ws:${ws}`]); return { ...out, free: true }; }
  return out;
}

/** The press: `{ status: 'started', crawlId, domain, maxPages }`, or a refusal with its reason. */
export async function startSeoReport(ctx, ws, body) {
  if (!(await flagOn(ctx))) return { _status: 403, status: 'refused', reason: 'SEO reports are not turned on.' };
  const host = competitorHost(body?.url);
  if (!host) return { _status: 400, status: 'refused', reason: 'That is not a public web address, so it cannot be crawled.' };
  const asked = body?.max_pages == null || body.max_pages === '' ? REPORT_DEFAULT_PAGES : Math.trunc(Number(body.max_pages));
  if (!(asked >= 1)) return { _status: 400, status: 'refused', reason: `Pages to read must be between 1 and ${REPORT_MAX_PAGES}.` };
  return launchPaidCrawl(ctx, ws, host, Math.min(asked, REPORT_MAX_PAGES));
}

/** The reports page: the balance and this workspace's reports, newest first (running ones asked of the crawler).
 *  Off is `{ on: false }`, not a 404: the sidebar asks on every page to decide whether to show the item. */
export async function readSeoReports(ctx, ws, { probe = false } = {}) {
  if (!(await flagOn(ctx))) return { on: false };
  if (probe) return { on: true };
  const { rows } = await ctx.pool.query(`${JOB_SQL} and mode = 'full' order by created_at desc limit 50`, [ws]);
  const jobs = await Promise.all(rows.map((j) => (j.status === 'running' ? refresh(ctx.pool, ctx.env, ws, j).catch(() => j) : j)));
  const [p] = (await ctx.pool.query(PACK_SQL, [ws])).rows;
  const pack = p ? { priceVersion: Number(p.version), credits: REPORT_PACK_CREDITS, usd: Number(p.pack_usd) } : null;
  const n = nums((await ctx.pool.query(CRAWL_CREDITS_SQL, [ws])).rows[0]);
  return { on: true, pack, ...n, freePages: FREE_SCAN_PAGES, creditsPerPage: REPORT_CREDITS_PER_PAGE, defaultPages: REPORT_DEFAULT_PAGES,
    maxPages: REPORT_MAX_PAGES, reports: jobs.map(view) };
}

/** One report: where it stands, and the crawler's findings once done. */
export async function readSeoReport(ctx, ws, crawlId) {
  if (!(await flagOn(ctx))) return { _status: 404, error: 'SEO reports are not turned on.' };
  return readCrawlJob(ctx, ws, crawlId);
}

/** CVL-616: one page of a done report's pages (the Pages tab), read from the crawler only when asked. */
export async function readSeoReportPages(ctx, ws, crawlId, after) {
  if (!(await flagOn(ctx))) return { _status: 404, error: 'SEO reports are not turned on.' };
  return readCrawlJobPages(ctx, ws, crawlId, after);
}
