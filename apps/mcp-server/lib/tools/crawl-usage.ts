/**
 * WHAT A CRAWL USED, AND WHAT IS LEFT (backlog 59, 77, 114).
 *
 * Crawled pages are charged when a crawl ends: 1 credit a page, at most the
 * crawl's limit (0245 `cvl_meter_crawl_job_pages`: least(pages_crawled,
 * max_pages)). The crawler can store a few rows past the limit; those are
 * never listed and never charged, and these readings say so with the count.
 */
import type { CrawlJob } from '../../../../packages/db/src/crawl-jobs';
import { pricingV2On } from '../../../../packages/db/src/pricing-v2';
import { crawlCharge } from '../../../../packages/db/src/plans';
import type { ToolContext } from '../registry';

/** The job's page count held to its limit, the credits that rule charges, and any overshoot. */
export function jobCounts(job: Pick<CrawlJob, 'status' | 'pages_crawled' | 'max_pages' | 'free_scan'>) {
  const pages = job.pages_crawled;
  const capped = pages === null ? null : Math.min(pages, job.max_pages);
  return {
    pages_crawled: capped,
    ...(pages !== null && pages > job.max_pages ? { pages_over_limit: pages - job.max_pages } : {}),
    // Posted once, when the crawl ends; nothing while it runs.
    // 0499 (CVL-540): a free scan costs nothing.
    credits_used: job.status === 'running' ? null : job.free_scan ? 0 : (capped ?? 0),
  };
}

/** What a started crawl can cost at most (backlog 114): 0 for a free scan (0499), else crawlCharge. */
export function maxCreditsOf(job: Pick<CrawlJob, 'max_pages' | 'free_scan'>, pagesLeft: number | null): number {
  return job.free_scan ? 0 : crawlCharge(job.max_pages, pagesLeft);
}

/** Today (UTC) for this workspace: crawl-API starts, their pages, and the crawl credits the ledger holds. */
export async function crawlsToday(ctx: ToolContext): Promise<{ crawls_started: number; pages_crawled: number; credits_charged: number }> {
  const rows = await ctx.db.query<{ crawls: number; pages: number; credits: number }>(
    `select
       (select count(*)::int from crawl_jobs where workspace_id = $1
          and created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC') as crawls,
       (select coalesce(sum(least(coalesce(pages_crawled, 0), max_pages)), 0)::int from crawl_jobs where workspace_id = $1
          and created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC') as pages,
       (select coalesce(-sum(amount), 0)::int from credit_ledger where workspace_id = $1 and action = 'crawl-pages'
          and created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC') as credits`,
    [ctx.workspaceId],
  );
  const r = rows[0];
  return { crawls_started: r?.crawls ?? 0, pages_crawled: r?.pages ?? 0, credits_charged: r?.credits ?? 0 };
}

/**
 * 0331: what is left of the account's crawl pages this month; null = no allowance on file (or before 0331).
 * 0353 (Pricing v2 V3): under CVL_PRICING_V2 the allowance is the step's PRICING.pagesScanned (pricing-v2.ts).
 */
export async function pagesLeftOf(ctx: ToolContext, env?: Record<string, string | undefined>): Promise<number | null> {
  try {
    const [r] = await ctx.db.query<{ n: number | null }>(
      'select public.cvl_account_pages_left(billing_account_id, $2)::int as n from workspaces where id = $1', [ctx.workspaceId, pricingV2On(env)]);
    return r?.n ?? null;
  } catch {
    return null;
  }
}
