/**
 * THE CRAWL API — crawl any public site (2026-10-06).
 *
 * Three tools, the same three calls REST serves: start, status (the light
 * index), page (the heavy fetch, optionally with a picture). The rules — caps,
 * robots, no private targets, no model calls — live in
 * `packages/db/src/crawl-jobs.ts`, so every door applies the same ones.
 *
 * A screenshot is returned under `screenshot: { mime_type, data_base64 }`.
 * The MCP transport lifts it out into an image content block (and out of the
 * response budget); REST serves the bytes as image/jpeg.
 */
import {
  CRAWL_API_CAPS,
  CrawlRefused,
  crawlScreenshot,
  findCrawlJob,
  nonWebScheme,
  listCrawlJobs,
  refreshCrawlJob,
  crawlRunFacts,
  startUrlCrawl,
  sweepCrawlWebhooks,
  type CrawlJob,
} from '../../../../packages/db/src/crawl-jobs';
import { crawlPages, latestCrawl, runningCrawl, spiderCall } from '../../../../packages/db/src/spider-crawl';
import { spec, ToolFailure, type McpTool, type ToolContext } from '../registry';
import { isFlagOn } from '../../../../packages/db/src/runtime-flags';
import { crawlsToday, jobCounts, maxCreditsOf, pagesLeftOf } from './crawl-usage';
import { isAskStepCaller } from '../../../../packages/db/src/ask-step-credential';

async function spiderEnv() {
  const { resolveEnv } = await import('../../../connect-server/lib/config.ts');
  return resolveEnv();
}

/** A CrawlRefused becomes a tool refusal carrying its code, status and detail. */
async function refusing<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CrawlRefused) throw new ToolFailure(err.message, { code: err.code, http_status: err.status, ...err.detail });
    throw err;
  }
}

function jobView(job: CrawlJob) {
  return {
    crawl_id: job.id,
    // Backlog 58: the spider's run id — the same `run_id` the site readings name.
    run_id: job.run_id,
    url: job.url,
    status: job.status,
    // Backlog 59: held to the limit; what the crawler stored past it is counted, never charged.
    ...jobCounts(job),
    limit: job.max_pages,
    depth: job.max_depth,
    mode: job.mode,
    render: job.render,
    started_at: job.created_at,
    finished_at: job.finished_at,
    // CVL-461 S16: how long it waited for a crawler slot, once the crawler has said (append-only; absent until then).
    ...(job.queued_seconds !== null && job.queued_seconds !== undefined ? { queued_seconds: job.queued_seconds } : {}),
    ...(job.reason ? { reason: job.reason } : {}),
    ...(job.webhook_url ? { webhook: { url: job.webhook_url, sent_at: job.webhook_sent_at, last_status: job.webhook_status } } : {}),
  };
}

export const crawlStart: McpTool = {
  ...spec('cvl_crawl_start'),
  async run(ctx: ToolContext, args: Record<string, unknown>) {
    const env = await spiderEnv();
    // CVL-723: an Ask step's crawl follows no redirect; decided from the credential (any door), failing closed.
    const askStep = await isAskStepCaller(ctx.db as never, ctx.credential, ctx.principal.kind);
    const started = await refusing(() =>
      startUrlCrawl(ctx.db, env, {
        workspaceId: ctx.workspaceId,
        tokenId: ctx.principal.kind === 'pat' ? ctx.principal.tokenId : null,
        url: args.url,
        maxPages: args.limit,
        maxDepth: args.depth,
        mode: args.mode,
        render: args.render,
        webhook: args.webhook,
        ...(askStep ? { maxRedirects: 0 as const } : {}),
      }),
    );
    const [today, pagesLeft] = await Promise.all([crawlsToday(ctx), pagesLeftOf(ctx)]);
    const maxCredits = maxCreditsOf(started.job, pagesLeft);
    return {
      evidence: 'indexed' as const,
      ...jobView(started.job),
      // Backlog 114: what this crawl can cost at most, against what the account holds.
      // 0331: pages inside what is left of the plan's month are free; 1 credit a page after, never more than the limit.
      max_credits: maxCredits,
      ...(started.job.free_scan ? { free_scan: true } : {}),
      ...(started.reused ? { reused: true } : {}),
      pages_left_this_month: pagesLeft,
      // CVL-446 #7b: no exact credit balance on any door (cvl_usage reads it as a step); the keys stay, null.
      balance: null,
      balance_after_max: null,
      pages_today: today.pages_crawled,
      // #98: the signing secret is never put in a tool answer (a model would read it).
      ...(started.webhookSecret ? { webhook_secret_url: `/api/crawl/${started.job.id}/webhook-secret`, webhook_note: WEBHOOK_SECRET_NOTE } : {}),
      next: [{ tool: 'cvl_crawl_status', args_prefilled: { crawl_id: started.job.id }, why: 'Follow the crawl; rows land while it runs.' }],
    };
  },
};

/** #98: where the secret is, said without the secret. */
export const WEBHOOK_SECRET_NOTE =
  'The signing secret is not shown here. A person or script gets it with POST https://convertlyft.example/api/crawl/<crawl_id>/webhook-secret and a crawl:run token (that issues a new one; the old one stops verifying). Each webhook POST carries a Convertlyft-Signature header: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>"> with that secret.';

const ROWS = 50;

export const crawlStatus: McpTool = {
  ...spec('cvl_crawl_status'),
  async run(ctx: ToolContext, args: Record<string, unknown>) {
    const env = await spiderEnv();
    if (args.crawl_id === undefined || args.crawl_id === null || args.crawl_id === '') {
      const [jobs, running, today, site] = await Promise.all([
        listCrawlJobs(ctx.db, ctx.workspaceId), runningCrawl(ctx.db, ctx.workspaceId), crawlsToday(ctx), latestCrawl(ctx.db, ctx.workspaceId),
      ]);
      return {
        evidence: 'indexed' as const,
        crawls: jobs.map(jobView),
        // Backlog 58: the SEO tab's own crawl of this site, by the same run_id; read it with cvl_site_pages.
        site_crawl: site ? { run_id: site.runId, status: site.status, started_at: site.startedAt, finished_at: site.finishedAt, read_with: 'cvl_site_pages' } : null,
        // S6 (D8): the limits are per crawl and one at a time — nothing per day.
        crawl_running: running !== null,
        limits: { running: CRAWL_API_CAPS.runningPerWorkspace, pages_per_crawl: CRAWL_API_CAPS.maxPagesPerCrawl },
        // Backlog 77: today's use, as the description promises (UTC day).
        today,
      };
    }
    const job = await refusing(async () => refreshCrawlJob(ctx.db, env, await findCrawlJob(ctx.db, ctx.workspaceId, args.crawl_id)));
    // A finished job with a webhook not yet sent is sent now rather than at
    // the next sweep. Never fails the read.
    if (job.status !== 'running' && job.webhook_url && !job.webhook_sent_at) {
      await sweepCrawlWebhooks(ctx.db, env, { workspaceId: ctx.workspaceId, limit: 5 }).catch(() => undefined);
    }
    const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(Math.trunc(args.limit), 200)) : ROWS;
    const offset = typeof args.offset === 'number' ? Math.max(0, Math.trunc(args.offset)) : 0;
    // Backlog 59: never a row past the crawl's limit.
    const want = Math.max(0, Math.min(limit, job.max_pages - offset));
    const { robots, failureReason } = await crawlRunFacts(env, job);
    const read = await crawlPages(env, { workspaceId: ctx.workspaceId, runId: job.run_id, limit: Math.max(1, want), offset }).catch(() => null);
    const stored = read?.total ?? 0;
    const total = Math.min(stored, job.max_pages);
    const pages = (read?.rows ?? []).slice(0, want).map((r) =>
      job.mode === 'links'
        ? { url: r.url, status: r.statusCode }
        : { url: r.url, status: r.statusCode, title: r.title ?? null, words: r.wordCount ?? null, findings: r.issueCount ?? 0 },
    );
    return {
      evidence: 'indexed' as const,
      ...jobView(job),
      total,
      offset,
      pages,
      // Backlog 77: what robots.txt said for this run, as the crawler recorded it.
      robots,
      // CVL-444 S6 (runtime flag seo_scan_stats, default OFF): why the crawl stopped, in the crawler's word; null
      // when it finished normally or did not say. Off, the key is left out.
      ...(await isFlagOn(ctx.db as never, 'seo_scan_stats') ? { failure_reason: failureReason } : {}),
      ...(stored > job.max_pages ? { rows_over_limit: stored - job.max_pages } : {}),
      ...(read === null ? { note: 'The crawler did not answer for the page list just now; the status above is current. Ask again shortly.' } : {}),
      ...(read && offset + pages.length < total ? { next_offset: offset + pages.length } : {}),
    };
  },
};

export const crawlPage: McpTool = {
  ...spec('cvl_crawl_page'),
  async run(ctx: ToolContext, args: Record<string, unknown>) {
    const env = await spiderEnv();
    const url = typeof args.url === 'string' ? args.url.trim() : '';
    if (url === '') throw new ToolFailure('url is required — a page exactly as cvl_crawl_status listed it.', { code: 'bad_argument' });
    const scheme = nonWebScheme(url);
    if (scheme) throw new ToolFailure(`Only http and https pages are in a crawl, not ${scheme}:.`, { code: 'bad_url', http_status: 400 });
    // [removed when published: a note that named a real site or a private business detail]
    // crawl of this workspace too, read from the same crawler, so its id is taken here as well.
    const [site] = typeof args.crawl_id === 'string'
      ? await ctx.db.query<{ run_id: string }>(
        `select task_id as run_id from seo_audit_runs where workspace_id = $1 and provider = 'spider' and task_id = $2 limit 1`,
        [ctx.workspaceId, args.crawl_id],
      )
      : [];
    const job = site
      ? { id: site.run_id, run_id: site.run_id, mode: 'full' }
      : await refusing(() => findCrawlJob(ctx.db, ctx.workspaceId, args.crawl_id));
    const links = job.mode === 'links';
    const q = `runId=${encodeURIComponent(job.run_id)}&url=${encodeURIComponent(url)}&format=markdown`;
    let page: Record<string, unknown>;
    try {
      page = await spiderCall<Record<string, unknown>>(env, `/api/crawl/content?${q}`, { workspaceId: ctx.workspaceId });
    } catch {
      throw new ToolFailure('that page is not in this crawl (yet) — read cvl_crawl_status for the urls it holds.', { code: 'no_such_page' });
    }
    const shot = args.screenshot === true
      ? await refusing(() => crawlScreenshot(env, { workspaceId: ctx.workspaceId, runId: job.run_id, url }))
      : null;
    return {
      evidence: 'indexed' as const,
      crawl_id: job.id,
      url: page.url ?? url,
      status: page.statusCode ?? null,
      title: page.title ?? null,
      description: page.description ?? null,
      h1: page.h1 ?? null,
      lang: page.lang ?? null,
      canonical: page.canonical ?? null,
      // Backlog 78: a links crawl is the map — no page text is returned.
      headings: links ? [] : (page.headings ?? []),
      markdown: links ? null : (page.markdown ?? null),
      markdown_truncated: links ? false : (page.markdownTruncated ?? false),
      words: links ? null : (page.wordCount ?? null),
      links: page.links ?? [],
      ...(links ? { limit: 'This is a links crawl: the map of addresses, without page text. Start a "full" crawl for the words.' } : page.notMeasured ? { limit: page.notMeasured } : {}),
      ...(shot ? { screenshot: { mime_type: shot.mimeType, data_base64: Buffer.from(shot.bytes).toString('base64') } } : {}),
    };
  },
};
