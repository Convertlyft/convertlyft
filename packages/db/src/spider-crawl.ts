import type { PgDriver } from './driver';
import { spendBlock, spendBlockReason } from './operator-budget';
import { isFlagOn } from './runtime-flags';
import { priorityRun } from '../../../apps/web/seo-recheck-first.mjs';
import { BIG_CRAWL, BIG_CRAWLS_RUNNING_SQL, CRAWL_RUNNING_HOURS, bigCrawlBusyReason, bigCrawlsAtOnce, bigCrawlsUnread, crawlSeconds } from '../../../apps/web/seo-crawl-defaults.mjs';

/**
 * THE SPIDER, FROM THE SERVER.
 *
 * Measured 2026-09-01: `seo_audit_runs` on production held four rows, all
 * DataForSEO, all 23–24 Aug — not one spider run had ever been started from
 * the app. Ask's only crawl verb handed an `execute` frame to the BROWSER
 * (`/seo/action` needs the owner's session), so it worked from the chat and
 * from nowhere else; the MCP door and the API could neither start a crawl nor
 * read one. Asked "go through my site and understand what we are selling",
 * Ask said "I cannot read your live pages from here" while the spider held
 * every page's HTML.
 *
 * The spider takes a crawler token and a workspace header — nothing a browser
 * holds and a server does not — so this seam runs anywhere: the chat, the MCP
 * door, `/api/ask`, a cron. Three rules:
 *
 * [removed when published: a note that named a real site or a private business detail]
 *     button read it off the rank-tracking market, which is a DataForSEO
 *     setting; a site with no rank targets could not be crawled at all.
 *   - THE ROW IS THE ONE THE TAB ALREADY POLLS. `seo_audit_runs` with
 *     `provider = 'spider'`, `status = 'posted'`, cost 0 — `seo-audit-poll.mjs`
 *     fills it in as the crawl finishes, whichever door started it.
 *   - NOTHING HERE COMPUTES A FACT ABOUT THE SITE. Pages and words come back
 *     as the spider stored them; the counts are the spider's. A reader that
 *     invented a verdict here would be a second audit engine that drifts.
 *
 * Mirrors `apps/web/seo-spider-client.mjs` (the browser-facing transport) on
 * purpose: same env names, same header, same error shape. That file is not
 * imported because it is an `.mjs` in the web app and this package is the
 * shared floor; the two are pinned against each other by their tests.
 */

export interface SpiderEnv {
  SEO_SPIDER_BASE_URL?: string;
  SPIDER_BASE_URL?: string;
  SEO_SPIDER_CRAWLER_TOKEN?: string;
  CRAWLER_TOKEN?: string;
}

export const WORKSPACE_HEADER = 'x-workspace-id';
/** CVL-872 (owner Q-872cap = 1): every crawl reads up to 5,000 pages, the room's CRAWL_MAX_PAGES. The spider's
 * [removed when published: a note that named a real site or a private business detail] */
export const MAX_CRAWL_PAGES = 5_000;
export const DEFAULT_CRAWL_PAGES = 100;

/**
 * Backlog 60 — WHAT A CRAWL OF A SITE NEVER FETCHES. A sign-in endpoint is not
 * a page: fetching it spends a page of the limit and files findings against a
 * redirect nobody lands on. Anchored globs on the path (the spider's
 * `excludePatterns`). nofollow is already honoured: the spider's
 * `followNofollow` defaults to false.
 */
export const SKIP_PATH_PATTERNS: readonly string[] = ['/api/auth/*'];

export class SpiderError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'SpiderError';
    this.status = status;
  }
}

export function spiderBase(env: SpiderEnv): string {
  return String(env.SEO_SPIDER_BASE_URL ?? env.SPIDER_BASE_URL ?? '').trim().replace(/\/+$/, '');
}
export function spiderToken(env: SpiderEnv): string {
  return String(env.SEO_SPIDER_CRAWLER_TOKEN ?? env.CRAWLER_TOKEN ?? '').trim();
}
export function hasSpider(env: SpiderEnv): boolean {
  return Boolean(spiderBase(env) && spiderToken(env));
}

/**
 * S40 — how a crawl was started. The spider stamps it on the run and the
 * research corpus keeps it; a caller that does not say is recorded as
 * 'unknown', never guessed. 'app' is a person in the product (the chat),
 * 'mcp' an outside client through a personal access token.
 */
export type CrawlOrigin = 'app' | 'mcp' | 'api' | 'schedule';
const ORIGIN_HEADER = 'x-spider-origin';

export interface CallOptions {
  workspaceId: string;
  method?: 'GET' | 'POST';
  body?: unknown;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  origin?: CrawlOrigin;
}

export async function spiderCall<T>(env: SpiderEnv, pathname: string, opts: CallOptions): Promise<T> {
  const base = spiderBase(env);
  const token = spiderToken(env);
  if (!base || !token) throw new SpiderError('The SEO spider is not configured');
  const fetchImpl = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 30_000);
  let res: Response;
  try {
    res = await fetchImpl(base + pathname, {
      method: opts.method ?? 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        [WORKSPACE_HEADER]: opts.workspaceId,
        ...(opts.origin ? { [ORIGIN_HEADER]: opts.origin } : {}),
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      signal: controller.signal,
    });
  } catch (err) {
    throw new SpiderError(
      (err as Error)?.name === 'AbortError'
        ? `The crawler did not answer within ${Math.round((opts.timeoutMs ?? 30_000) / 1000)}s`
        : 'The crawler could not be reached',
    );
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* handled below */ }
  if (!res.ok) {
    // The spider answers `{ error }`. Never echo the raw body: it can carry a
    // crawled page's markup.
    const detail = typeof (json as { error?: unknown })?.error === 'string' ? (json as { error: string }).error : `HTTP ${res.status}`;
    throw new SpiderError(detail, res.status);
  }
  if (json === null) throw new SpiderError('The crawler returned a body we could not read', res.status);
  return json as T;
}

export type StartCrawlResult =
  | { ok: true; runId: string; url: string; maxPages: number }
  | { ok: false; reason: string };

/** S28 — whether this workspace's site has a login saved (0200). Reads the
 *  kind only, never the vault. */
export async function hasSavedLogin(db: PgDriver, workspaceId: string): Promise<boolean> {
  try {
    const rows = await db.query<{ login_kind: string | null }>(
      'select login_kind from seo_site_access where workspace_id = $1',
      [workspaceId],
    );
    return Boolean(rows[0]?.login_kind);
  } catch (err) {
    if ((err as { code?: string })?.code === '42P01') return false;
    throw err;
  }
}

/**
 * S6 (D8) — ONE CRAWL AT A TIME PER WORKSPACE, WHICHEVER DOOR STARTED IT.
 *
 * A crawl is running when the crawl API holds a `running` job (crawl_jobs)
 * or the SEO tab holds a `posted` spider run (seo_audit_runs — any source,
 * list crawls too), younger than CRAWL_RUNNING_HOURS (CVL-872: 24, the longest
 * a big crawl can run). A row older than that is one nobody closed, not
 * a crawl. Both are closed every 5 minutes by their crons, so a finished crawl
 * stops holding the workspace within one sweep. `apps/web/seo-crawl-guard.mjs`
 * is the same rule for the SEO room (an .mjs cannot import this file); the two
 * are pinned against each other by apps/web/tests/seo-crawl-one-at-a-time.test.ts.
 */
export const RUNNING_CRAWL_SQL = `
  select door, to_char(started_at at time zone 'UTC', 'HH24:MI') as started_utc from (
    select 'api' as door, created_at as started_at from crawl_jobs
     where workspace_id = $1 and status = 'running' and created_at > now() - interval '${CRAWL_RUNNING_HOURS} hours'
    union all
    select 'site' as door, started_at from seo_audit_runs s
     where workspace_id = $1 and provider = 'spider' and status = 'posted' and started_at > now() - interval '${CRAWL_RUNNING_HOURS} hours'
       -- PT11 (0318): the page-types job's own list crawl of visited addresses holds no one back.
       and not exists (select 1 from page_type_crawl_asks a where a.workspace_id = $1 and a.run_id = s.task_id)
  ) r order by started_at desc limit 1`;

export interface RunningCrawl { door: 'api' | 'site'; started_utc: string }

export async function runningCrawl(db: PgDriver, workspaceId: string): Promise<RunningCrawl | null> {
  return (await db.query<RunningCrawl>(RUNNING_CRAWL_SQL, [workspaceId]))[0] ?? null;
}

/**
 * CVL-872 (Q-872-big3 A): why a crawl of `maxPages` cannot start while SEO_BIG_CRAWLS_AT_ONCE big crawls run on the
 * crawler (every door's, 0585), or null; the room's own line (seo-crawl-defaults.mjs). An unread count holds nothing
 * (bigCrawlsUnread).
 * ponytail: a count, not a lock, so two starts in the same instant can both pass; a global advisory lock if that matters.
 */
export async function bigCrawlBusy(db: PgDriver, env: object, maxPages: number): Promise<string | null> {
  if (!(maxPages > BIG_CRAWL.over)) return null;
  const running = await db.query<{ running: number }>(BIG_CRAWLS_RUNNING_SQL).then((r) => Number(r[0]?.running ?? 0), bigCrawlsUnread);
  return running >= bigCrawlsAtOnce({ ...process.env, ...env }) ? bigCrawlBusyReason(running) : null;
}

export function runningCrawlReason(r: RunningCrawl): string {
  return `A crawl is already running for this workspace (started ${r.started_utc} UTC) — one at a time. `
    + (r.door === 'api' ? 'It was started through the crawl API; read it with cvl_crawl_status.' : 'It shows live on Site audit.');
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * polls. Refuses — writing nothing — when the workspace has no site url, when
 * the spider is not configured, or when the spider accepted without a run id.
 */
export async function startSiteCrawl(
  db: PgDriver,
  env: SpiderEnv,
  // CVL-482 1.13: requestedBy 'user' (a person's token or the in-app chat) runs the SEO chain at once when it lands.
  input: {
    workspaceId: string; maxPages?: number; fetchImpl?: typeof fetch; origin?: CrawlOrigin; requestedBy?: 'user';
    /** CVL-461 S18 (seo_one_crawl_config): the room's custom and robots/rewrite rules and its Search Console seeds,
     *  built by apps/web/seo-crawl-config.mjs, so this door's crawl is the room button's. Never a login. */
    extras?: { rules?: Record<string, unknown>; gscSeeds?: string[]; verifiedOwner?: boolean };
    /** CVL-723: an Ask step's crawl follows no redirect (the crawler's config.maxRedirects, sp#280); only 0 is sent. */
    maxRedirects?: 0;
  },
): Promise<StartCrawlResult> {
  if (!hasSpider(env)) {
    return { ok: false, reason: 'The crawler is not configured on this deployment, so nothing was crawled.' };
  }
  const rows = await db.query<{ site_url: string | null; seo_render: boolean | null }>(
    `select site_url, seo_render from workspaces where id = $1`,
    [input.workspaceId],
  );
  const site = rows[0]?.site_url?.trim() ?? '';
  if (!site) {
    return { ok: false, reason: 'This workspace has no site address on record, so there is nothing to crawl. Set it in Settings first.' };
  }
  let url: string;
  try {
    const parsed = new URL(site);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('scheme');
    url = parsed.origin;
  } catch {
    return { ok: false, reason: 'This workspace’s site address is not a web address, so nothing was crawled.' };
  }
  const maxPages = Math.min(Math.max(1, Math.trunc(Number(input.maxPages) || DEFAULT_CRAWL_PAGES)), MAX_CRAWL_PAGES);
  const running = await runningCrawl(db, input.workspaceId);
  if (running) return { ok: false, reason: runningCrawlReason(running) };
  const busy = await bigCrawlBusy(db, env, maxPages);
  if (busy) return { ok: false, reason: busy };
  // 0265 / pricing spec §6: the same gate the crawl API's door asks
  // (crawl-jobs.ts). A crawl is paid per page, and this door — cvl_run_crawl
  // and the API — was the one that never asked.
  const blocked = await spendBlock(db, input.workspaceId);
  if (blocked) return { ok: false, reason: spendBlockReason(blocked) };

  // S28 — A SITE WITH A SAVED LOGIN IS NOT CRAWLED THROUGH THIS DOOR. The
  // login lives in the vault and has exactly one reader, the SEO room's
  // `run-audit`; a crawl started here without it would read the login page
  // and report it as the site, which is the one outcome S28 forbids. Refused,
  // and the owner is told where the crawl that logs in is started. Before
  // 0200 there is no table and no login (42P01), and nothing changes.
  if (await hasSavedLogin(db, input.workspaceId)) {
    return {
      ok: false,
      reason: 'This site has a saved login, and a crawl started from here does not carry it. '
        + 'Start the crawl from the site crawl tab of the SEO room, which logs in first.',
    };
  }

  // CVL-461 S19 (seo_recheck_first): the same re-check list Site audit's Crawl button sends — the site's last full
  // crawl, whose layouts and problem pages the crawler reads first (SPIDER_LAYOUT_FIRST). Null while off or none.
  const fromRun = await priorityRun({ isFlagOn: (_pool, name) => isFlagOn(db, name) },
    { query: async (sql, params) => ({ rows: await db.query(sql, params) }) }, input.workspaceId).catch(() => null);

  let runId: string;
  try {
    const json = await spiderCall<{ runId?: unknown }>(env, '/api/crawl/start', {
      workspaceId: input.workspaceId,
      method: 'POST',
      // S14 — THE OWNER'S SWITCH, AND ONLY HIS.
      //
      // `renderJs` is sent only when he has actually set it. Sending `false`
      // where he has said nothing would look identical to him switching it
      // off, and the crawler could never apply its own rule — which is the
      // one that reads the shells it found last time. Three states, and the
      // third is silence.
      body: {
        url,
        config: {
          maxPages,
          // CVL-872: a crawl over 500 pages stops at 8 hours; a smaller one is sent as it always was.
          ...(crawlSeconds(maxPages) ? { maxSeconds: crawlSeconds(maxPages) } : {}),
          ...(input.extras?.rules ?? {}),
          excludePatterns: [...new Set([...(Array.isArray(input.extras?.rules?.excludePatterns) ? input.extras.rules.excludePatterns as string[] : []), ...SKIP_PATH_PATTERNS])],
          // Backlog 59: every stored row (redirects included) counts against the limit.
          strictPageLimit: true,
          ...(typeof rows[0]?.seo_render === 'boolean' ? { renderJs: rows[0].seo_render } : {}),
          // S43: the owner proved this site in Search Console (seo-gsc-seeds.mjs, seo_verified_pace), as the room's crawl says.
          ...(input.extras?.verifiedOwner === true ? { verifiedOwner: true } : {}),
          ...(input.maxRedirects === 0 ? { maxRedirects: 0 } : {}),
        },
        // Beside `config`, as the room's crawl sends it (seo-spider-client.mjs): the crawler reads `priority` at the top
        // [removed when published: a note that named a real site or a private business detail]
        ...(fromRun ? { priority: { fromRun } } : {}),
        ...(input.extras?.gscSeeds?.length ? { gsc: { seeds: input.extras.gscSeeds } } : {}),
      },
      fetchImpl: input.fetchImpl,
      ...(input.origin ? { origin: input.origin } : {}),
    });
    if (typeof json?.runId !== 'string' || json.runId === '') {
      return { ok: false, reason: 'The crawler accepted the request without returning a run id, so nothing was recorded.' };
    }
    runId = json.runId;
  } catch (err) {
    const why = err instanceof SpiderError ? err.message : 'the crawl could not be started';
    return { ok: false, reason: `The crawler did not accept the crawl: ${why}. Nothing was measured.` };
  }
  // `task_id` holds the spider run id — the column keeps its name because its
  // job is unchanged: the handle the read route polls with.
  // Deploy gate: seo_audit_runs.requested_by is migration 0466; it must be applied before this code is live.
  // 0466: requested_by is named only for a person's crawl, so cvl_admin's column grant (0259) stays enough for a re-run.
  const user = input.requestedBy === 'user';
  await db.exec(
    `insert into seo_audit_runs (workspace_id, task_id, status, cost_usd, provider, source${user ? ', requested_by' : ''})
     values ($1, $2, 'posted', 0, 'spider', 'app'${user ? ", 'user'" : ''})`,
    [input.workspaceId, runId],
  );
  return { ok: true, runId, url, maxPages };
}

export interface LatestCrawl {
  runId: string;
  status: 'posted' | 'done' | 'failed';
  provider: string;
  startedAt: string;
  finishedAt: string | null;
  /** The spider's own closing counters, when the row has been filled in. */
  summary: Record<string, unknown> | null;
}

/** The newest spider crawl of this workspace, or null. S26: never a LIST
 *  crawl (`source = 'list'`, 0199) — every caller reads this as the site's
 *  pages, and a list crawl opened only the few on its list. */
export async function latestCrawl(db: PgDriver, workspaceId: string): Promise<LatestCrawl | null> {
  const rows = await db.query<{
    task_id: string; status: LatestCrawl['status']; provider: string; started_at: string; finished_at: string | null; summary: Record<string, unknown> | null;
  }>(
    `select task_id, status, provider,
            to_char(started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as started_at,
            to_char(finished_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as finished_at,
            summary
       from seo_audit_runs
      where workspace_id = $1 and provider = 'spider' and task_id is not null and source <> 'list'
      order by started_at desc
      limit 1`,
    [workspaceId],
  );
  const r = rows[0];
  if (!r) return null;
  return { runId: r.task_id, status: r.status, provider: r.provider, startedAt: r.started_at, finishedAt: r.finished_at, summary: r.summary ?? null };
}

export interface CrawlPageRow {
  url: string;
  statusCode: number;
  title: string | null;
  description: string | null;
  h1: string | null;
  wordCount: number | null;
  issueCount: number;
  worstSeverity: string | null;
  indexable: boolean;
  [key: string]: unknown;
}

/** The pages of one crawl, in the spider's own row shape. */
export async function crawlPages(
  env: SpiderEnv,
  input: { workspaceId: string; runId: string; limit?: number; offset?: number; fetchImpl?: typeof fetch },
): Promise<{ total: number; rows: CrawlPageRow[] }> {
  const limit = Math.min(Math.max(1, Math.trunc(Number(input.limit) || 100)), 500);
  const offset = Math.max(0, Math.trunc(Number(input.offset) || 0));
  const json = await spiderCall<{ total: number; rows: CrawlPageRow[] }>(
    env,
    `/api/crawl/pages?runId=${encodeURIComponent(input.runId)}&limit=${limit}&offset=${offset}`,
    { workspaceId: input.workspaceId, fetchImpl: input.fetchImpl, timeoutMs: 60_000 },
  );
  return { total: Number(json.total ?? 0), rows: Array.isArray(json.rows) ? json.rows : [] };
}

export interface PageIssue { id: string; title: string; severity: string; fix?: string | null }
export interface PageContent {
  url: string;
  statusCode: number;
  title: string | null;
  description: string | null;
  h1: string | null;
  lang: string | null;
  canonical: string | null;
  headings: Array<{ level: number; text: string }>;
  text: string | null;
  wordCount: number | null;
  truncated: boolean;
  notMeasured?: string;
  issues: PageIssue[];
  /** The page detail's stored facts (checks, word count, render decision), or null when that read failed. */
  facts: Record<string, unknown> | null;
}

/** One page's words (the spider's content reader) merged with its findings
 *  (the page detail). Two reads, because the spider keeps them apart. */
export async function crawlPageContent(
  env: SpiderEnv,
  input: { workspaceId: string; runId: string; url: string; fetchImpl?: typeof fetch },
): Promise<PageContent> {
  const q = `runId=${encodeURIComponent(input.runId)}&url=${encodeURIComponent(input.url)}`;
  const opts = { workspaceId: input.workspaceId, fetchImpl: input.fetchImpl };
  const [content, detail] = await Promise.all([
    spiderCall<Omit<PageContent, 'issues' | 'facts'>>(env, `/api/crawl/content?${q}`, opts),
    spiderCall<{ issues?: PageIssue[]; page?: Record<string, unknown> }>(env, `/api/crawl/page?${q}`, opts)
      .catch(() => ({ issues: [] as PageIssue[], page: undefined })),
  ]);
  return {
    ...content,
    issues: Array.isArray(detail.issues) ? detail.issues : [],
    facts: detail.page && typeof detail.page === 'object' ? detail.page : null,
  };
}
