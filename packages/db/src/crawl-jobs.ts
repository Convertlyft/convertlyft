/**
 * THE CRAWL API — crawl any public URL, over REST and MCP (2026-10-06).
 *
 * Owner decisions, binding: a plain service like a public crawling API, any
 * public URL, FREE, with these caps per workspace. They are named constants so
 * the owner can move them; nothing here is a price.
 *
 * The crawler is the same Convertlyft spider the SEO tab uses
 * (`spider-crawl.ts`), called with three things the site audit does not send:
 *   - `respectRobots: true`, always — a stranger's robots.txt is obeyed;
 *   - `skipModelCalls: true` — no page classifier and no judgements, so a crawl
 *     costs compute and nothing else;
 *   - the target is the caller's, not the workspace's site. The spider's own
 *     guard refuses private and internal addresses on every hop.
 *
 * A job is NOT a site audit: it lives in `crawl_jobs` (0235), never in
 * `seo_audit_runs`, so a crawl of somebody else's site never reads as this
 * site's audit.
 */
import { queueLaneBody } from './queue-lane';
import { createHmac, randomBytes } from 'node:crypto';
import { pinnedFetch } from '../../operator/src/pinned-fetch';
import { isBlockedHostname } from '../../operator/src/ssrf-guard';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { PgDriver } from './driver';
import { spendBlock, spendBlockReason } from './operator-budget';
import { spiderBase, spiderCall, spiderToken, hasSpider, SpiderError, WORKSPACE_HEADER, runningCrawl, runningCrawlReason, SKIP_PATH_PATTERNS, MAX_CRAWL_PAGES, bigCrawlBusy, type SpiderEnv } from './spider-crawl';
import { crawlSeconds } from '../../../apps/web/seo-crawl-defaults.mjs';
import { isFlagOn } from './runtime-flags';
import { FREE_SCAN_PAGES } from './free-scan';
import { PUBLIC_SCANS_PER_DAY, scanAllowance, spendScan } from './public-door-limits';
import { storeCrawlSummary } from '../../../apps/web/seo-native-summary.mjs';

/** CVL-540: the runtime flag that sells SEO reports; while on, crawls of any site need credits up front. */
export const SEO_REPORTS_FLAG = 'seo_reports';
/**
 * CVL-540 — what an account can still spend on pages: its credit balance, plus the plan's free pages left this
 * month, minus the pages its running crawls may still read (held). apps/web/seo-reports.mjs carries the same text;
 * apps/web/tests/cvl540-seo-reports.test.ts pins the two equal.
 */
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

/** 0499: a crawl of ANOTHER site of up to this many pages is the free scan while seo_reports is on (the public scan's size). */
// CVL-568: the one constant lives in free-scan.ts (light enough for /pricing); re-exported for every reader here.
export { FREE_SCAN_PAGES };
/** A free scan of the same site (bare host, a full crawl) within 24 h is reused instead of crawled again. */
export const FREE_SCAN_REUSE_SQL = `select id, max_pages from public.crawl_jobs
  where workspace_id = $1 and free_scan and mode = 'full' and regexp_replace(regexp_replace(lower(split_part(split_part(url, '/', 3), ':', 1)), '^www\\.', ''), '\\.$', '') = $2
    and status in ('running', 'done') and created_at > now() - interval '24 hours'
  order by created_at desc limit 1`;

/** The free scan's caps across every workspace, as the crawler's scan lane: a site (bare host), then everyone. */
export const FREE_SCANS_PER_HOST_15_MIN = 3;
export const FREE_SCANS_PER_HOUR_DEFAULT = 120;
export const FREE_SCAN_CAPS_SQL = `select
    (select count(*) from public.crawl_jobs where free_scan and created_at > now() - interval '15 minutes'
       and regexp_replace(regexp_replace(lower(split_part(split_part(url, '/', 3), ':', 1)), '^www\\.', ''), '\\.$', '') = $1)::int as host_recent,
    (select count(*) from public.crawl_jobs where free_scan and created_at > now() - interval '1 hour')::int as global_recent`;
export const FREE_SCAN_DAY_REFUSAL = `You've used today's ${PUBLIC_SCANS_PER_DAY} free scans for this workspace. More at 00:00 UTC, or read more than ${FREE_SCAN_PAGES} pages.`;
export const FREE_SCAN_HOST_REFUSAL = `This site has had 3 free scans in the last 15 minutes. Try again in a few minutes, or read more than ${FREE_SCAN_PAGES} pages.`;
export const FREE_SCAN_BUSY_REFUSAL = `Free scans are busy right now. Try again within the hour, or read more than ${FREE_SCAN_PAGES} pages.`;
export const freeScansPerHour = (env: Record<string, unknown>): number => {
  const n = Math.trunc(Number(env.CVL_FREE_SCANS_PER_HOUR));
  return n > 0 ? n : FREE_SCANS_PER_HOUR_DEFAULT;
};

/* [removed when published: a note that named a real site or a private business detail] */
export const bareCrawlHost: (raw: string | null | undefined) => string | null = (raw) => {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, '').replace(/\.$/, '') || null; } catch { return null; }
};
/** CVL-540 (owner, 2026-10-28): while seo_reports is on, another site is the free scan up to FREE_SCAN_PAGES, then
 * [removed when published: a note that named a real site or a private business detail]
 *  bare host, keeps master's path (credits never block it, CVL-448); SEO reports apply the rule to every site. */
export const crawlPayment = (maxPages: number, ownSite = false): 'as-before' | 'free-scan' | 'paid' =>
  (ownSite ? 'as-before' : maxPages <= FREE_SCAN_PAGES ? 'free-scan' : 'paid');

export interface CreditsShort { reason: string; balance: number; pagesLeft: number; held: number }

/** Null when the account can cover `pages`; else the refusal. Takes the account's lock (two sites, one balance). */
export async function crawlCreditsShort(tx: Pick<PgDriver, 'query'>, workspaceId: string, pages: number): Promise<CreditsShort | null> {
  const [r] = await tx.query<{ acct: string | null; balance: string; pages_left: string; held: string }>(CRAWL_CREDITS_SQL, [workspaceId]);
  if (!r?.acct) return null;
  await tx.query(`select pg_advisory_xact_lock(hashtext('crawl_credits:' || $1))`, [r.acct]);
  const [n] = await tx.query<{ balance: string; pages_left: string; held: string }>(CRAWL_CREDITS_SQL, [workspaceId]);
  const balance = Number(n?.balance ?? 0);
  const pagesLeft = Number(n?.pages_left ?? 0);
  const held = Number(n?.held ?? 0);
  if (balance + pagesLeft - held >= pages) return null;
  return { balance, pagesLeft, held, reason: creditsShortReason(pages, balance, pagesLeft, held) };
}

/** The API / MCP door's refusal: the owner's sentence, with no balance in it (CVL-446 #7b). */
export const apiCreditsShortReason = (pages: number): string =>
  `This crawl can read up to ${pages.toLocaleString('en-US')} pages, more than your plan's pages and credits cover. Buy credits or lower the page limit.`;

export function creditsShortReason(pages: number, balance: number, pagesLeft: number, held: number): string {
  const n = (x: number) => x.toLocaleString('en-US');
  return `This can read up to ${n(pages)} pages, at 1 credit a page after your free pages. You have ${n(balance)} credits`
    + `${pagesLeft > 0 ? ` and ${n(pagesLeft)} free pages left this month` : ''}`
    + `${held > 0 ? `, and crawls still running may use ${n(held)} of them` : ''}. Buy credits or lower the page limit.`;
}

/**
 * The limits (D8, Agent Surface S6, 2026-10-09): by pages per crawl and one
 * crawl at a time per workspace — nothing per day. The 2,000-pages and
 * 20-crawls daily caps of 2026-10-06 are gone because D8 does not keep them.
 * Failed pages (4xx, 5xx, timeouts) do not spend the limit: the crawler counts
 * only pages the site served. Change here; every door reads these.
 */
export const CRAWL_API_CAPS = {
  /** Crawls running at once, per workspace — across every door (`runningCrawl`). */
  runningPerWorkspace: 1,
  /** Pages one crawl may fetch (CVL-872, owner Q-872cap = 1: every crawl up to 5,000, as the site crawl's MAX_CRAWL_PAGES). */
  maxPagesPerCrawl: MAX_CRAWL_PAGES,
} as const;

export const DEFAULT_API_CRAWL_PAGES = 100;
export const MAX_API_CRAWL_DEPTH = 50;
const WEBHOOK_MAX_ATTEMPTS = 5;

export type CrawlMode = 'full' | 'links';
export type CrawlRender = 'auto' | 'always' | 'never';
export type CrawlJobStatus = 'running' | 'done' | 'failed' | 'cancelled';

export interface CrawlJob {
  id: string;
  workspace_id: string;
  run_id: string;
  url: string;
  max_pages: number;
  max_depth: number | null;
  mode: CrawlMode;
  render: CrawlRender;
  webhook_url: string | null;
  status: CrawlJobStatus;
  pages_crawled: number | null;
  /** S6 — the crawler's own figures, once the crawl has ended; null = not reported. */
  bytes_fetched: number | null;
  cpu_seconds: number | null;
  /** CVL-461 S16 — seconds the crawl waited for a crawler slot, as the crawler reported it (0469); null = not reported. */
  queued_seconds: number | null;
  reason: string | null;
  created_at: string;
  finished_at: string | null;
  webhook_sent_at: string | null;
  webhook_status: number | null;
  /** 0499 (CVL-540): a free scan, which costs nothing. */
  free_scan?: boolean;
}

/** A refusal a door turns into its status code. `bucket` is set on a cap. */
export class CrawlRefused extends Error {
  constructor(
    message: string,
    readonly status: 400 | 402 | 403 | 404 | 409 | 429 | 503,
    readonly code: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'CrawlRefused';
  }
}

/* ------------------------------------------------------------------ */
/* Addresses                                                           */
/* ------------------------------------------------------------------ */

/**
 * Private, loopback, link-local, CGNAT, multicast, reserved — v4 and v6, in
 * every spelling. Backlog #99: one judge, the v6-hardened `ssrf-guard` (#483).
 * The dotted-only check this replaced let [::ffff:7f00:1] — what the URL
 * parser makes of [::ffff:127.0.0.1] — and NAT64 / 6to4 literals through.
 * Anything that is not an address at all counts as private.
 */
export function addressIsPrivate(ip: string): boolean {
  return isIP(ip) === 0 || isBlockedHostname(ip);
}

const PRIVATE_SUFFIXES = ['.local', '.internal', '.localhost', '.lan', '.home', '.corp', '.intranet'];

/**
 * The shape check every target passes before it reaches the spider: http(s),
 * no credentials in the URL, a real hostname, no private address literal. The
 * spider re-checks with DNS on every hop; this is the cheap refusal at our door.
 */
export function checkTargetUrl(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim() === '') throw new CrawlRefused('url is required — the site to crawl, like https://example.com', 400, 'bad_url');
  if (raw.length > 2048) throw new CrawlRefused('url is longer than 2,048 characters', 400, 'bad_url');
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new CrawlRefused(`${raw} is not a web address`, 400, 'bad_url');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new CrawlRefused('only http and https addresses can be crawled', 400, 'bad_url');
  if (u.username || u.password) throw new CrawlRefused('a url with a username or password in it is refused', 400, 'bad_url');
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || !host.includes('.') && !isIP(host) || PRIVATE_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new CrawlRefused(`${u.hostname} is not a public address`, 400, 'private_target');
  }
  if (isIP(host) && addressIsPrivate(host)) throw new CrawlRefused(`${u.hostname} is a private address`, 400, 'private_target');
  u.hash = '';
  return u.toString();
}

/**
 * Backlog #95: the scheme of an address that is not a web address (file:,
 * data:, ftp:, javascript:), or null. A bare host — example.com, or
 * example.com:8080 — has no scheme and passes; the crawler judges the rest.
 */
export function nonWebScheme(raw: string): string | null {
  const m = /^\s*([a-z][a-z0-9+.-]*):/i.exec(raw);
  if (!m) return null;
  const scheme = m[1]!.toLowerCase();
  if (scheme === 'http' || scheme === 'https' || scheme.includes('.')) return null;
  return /^\s*[a-z0-9-]+:\d+(\/|$)/i.test(raw) ? null : scheme;
}

/** A webhook target: HTTPS only, and every address it resolves to public. */
export async function checkWebhookUrl(raw: unknown, resolve: typeof lookup = lookup): Promise<string> {
  if (typeof raw !== 'string' || raw.trim() === '') throw new CrawlRefused('webhook must be an https URL', 400, 'bad_webhook');
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new CrawlRefused('webhook is not a web address', 400, 'bad_webhook');
  }
  if (u.protocol !== 'https:') throw new CrawlRefused('webhook must be https', 400, 'bad_webhook');
  if (u.username || u.password) throw new CrawlRefused('webhook may not carry a username or password', 400, 'bad_webhook');
  if (raw.length > 2048) throw new CrawlRefused('webhook is longer than 2,048 characters', 400, 'bad_webhook');
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || PRIVATE_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new CrawlRefused('webhook must point at a public address', 400, 'private_webhook');
  }
  const addresses = isIP(host) ? [{ address: host }] : await resolve(host, { all: true }).catch(() => []);
  if (addresses.length === 0) throw new CrawlRefused(`webhook host ${u.hostname} does not resolve`, 400, 'bad_webhook');
  if (addresses.some((a) => addressIsPrivate(a.address))) {
    throw new CrawlRefused('webhook must point at a public address', 400, 'private_webhook');
  }
  return u.toString();
}

/* ------------------------------------------------------------------ */
/* Start                                                               */
/* ------------------------------------------------------------------ */

export interface StartUrlCrawlInput {
  workspaceId: string;
  tokenId: string | null;
  url: unknown;
  maxPages?: unknown;
  maxDepth?: unknown;
  mode?: unknown;
  render?: unknown;
  webhook?: unknown;
  /** CVL-723: an Ask step's crawl follows no redirect (the crawler's config.maxRedirects, sp#280); only 0 is sent. */
  maxRedirects?: 0;
  fetchImpl?: typeof fetch;
  resolve?: typeof lookup;
}

function intIn(raw: unknown, min: number, max: number, name: string): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new CrawlRefused(`${name} must be a whole number from ${min} to ${max}`, 400, 'bad_argument');
  return n;
}

function oneOf<T extends string>(raw: unknown, allowed: readonly T[], fallback: T, name: string): T {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw === 'string' && (allowed as readonly string[]).includes(raw)) return raw as T;
  throw new CrawlRefused(`${name} must be one of ${allowed.join(', ')}`, 400, 'bad_argument');
}

export interface StartedCrawl {
  job: CrawlJob;
  /** Shown once: what the webhook body is signed with. */
  webhookSecret: string | null;
  /** CVL-540: a free scan of the same site within 24 h, handed back instead of a new crawl. */
  reused?: boolean;
}

export async function startUrlCrawl(db: PgDriver, env: SpiderEnv, input: StartUrlCrawlInput): Promise<StartedCrawl> {
  const url = checkTargetUrl(input.url);
  const depth = intIn(input.maxDepth, 0, MAX_API_CRAWL_DEPTH, 'depth');
  // Depth 0 is documented as "the start page only"; the spider's schema starts at 1,
  // so it is sent as a one-page crawl with no depth.
  const maxPages = depth === 0 ? 1 : intIn(input.maxPages, 1, CRAWL_API_CAPS.maxPagesPerCrawl, 'limit') ?? DEFAULT_API_CRAWL_PAGES;
  const maxDepth = depth === 0 ? null : depth;
  const mode = oneOf<CrawlMode>(input.mode, ['full', 'links'], 'full', 'mode');
  const render = oneOf<CrawlRender>(input.render, ['auto', 'always', 'never'], 'auto', 'render');
  const webhookUrl = input.webhook === undefined || input.webhook === null || input.webhook === ''
    ? null
    : await checkWebhookUrl(input.webhook, input.resolve);
  if (!hasSpider(env)) throw new CrawlRefused('The crawler is not configured on this deployment, so nothing was crawled.', 503, 'crawler_unavailable');
  // CVL-872 (Q-872-big3 A): a crawl over 500 pages waits while the crawler runs its share of big ones.
  const busy = await bigCrawlBusy(db, env, maxPages);
  if (busy) throw new CrawlRefused(busy, 429, 'big_crawls_busy', { retry_after: 900 });

  // One workspace's starts are serialised, so two presses cannot both pass the
  // running cap. The lock is the transaction's and ends with it.
  // CVL-461 S16: read before the lock — a flag read is its own transaction, never one inside the workspace's lock.
  const lane = await queueLaneBody(db, 'api');
  const pay = { host: bareCrawlHost(url) ?? '' };
  const payment = (await isFlagOn(db as never, SEO_REPORTS_FLAG))
    ? crawlPayment(maxPages, pay.host !== '' && pay.host === bareCrawlHost((await db.query<{ site_url: string | null }>('select site_url from public.workspaces where id = $1', [input.workspaceId]))[0]?.site_url))
    : 'as-before';
  const scanKey = `ws:${input.workspaceId}`;
  if (payment === 'free-scan') {
    // The free scan of the same site within 24 h is reused, and spends nothing (a full crawl only).
    const [again] = mode === 'full' ? await db.query<{ id: string }>(FREE_SCAN_REUSE_SQL, [input.workspaceId, pay.host]) : [];
    const reused = again ? await findCrawlJob(db, input.workspaceId, again.id).catch(() => null) : null;
    if (reused) return { job: reused, webhookSecret: null, reused: true };
    const hit = await scanAllowance(db, scanKey);
    if (hit) throw new CrawlRefused(FREE_SCAN_DAY_REFUSAL, 429, 'scan_limit', { retry_after: hit.retryAfter });
  }
  const started = await db.transaction(async (tx) => {
    await tx.query(`select pg_advisory_xact_lock(hashtext('crawl_jobs:' || $1))`, [input.workspaceId]);
    // 0245: pages are metered when the run ends; credits never block (CVL-448).
    const blocked = await spendBlock(tx, input.workspaceId);
    // 0259: a suspended account is refused as itself (403), never as a ceiling to wait out.
    if (blocked === 'suspended') throw new CrawlRefused(spendBlockReason(blocked), 403, 'account_suspended');
    if (blocked) {
      const d = new Date();
      const retryDay = Math.ceil((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - d.getTime()) / 1000);
      throw new CrawlRefused(spendBlockReason(blocked), 402, 'platform_cap', { retry_after: retryDay });
    }
    // S6 — the SEO room's site crawl counts too: one crawl per workspace, whichever door.
    const running = await runningCrawl(tx, input.workspaceId);
    if (running) {
      throw new CrawlRefused(
        `${runningCrawlReason(running)} Try again when it finishes.`,
        429, 'rate_limited', { bucket: 'running', limit: CRAWL_API_CAPS.runningPerWorkspace, retry_after: 60 },
      );
    }
    // CVL-540: while SEO reports sell credits, every crawl of any site needs the credits for its page limit.
    if (payment === 'paid') {
      const short = await crawlCreditsShort(tx, input.workspaceId, maxPages);
      if (short) {
        // CVL-446 #7b: no exact balance on any door, so the API names no balance, free pages or held pages.
        throw new CrawlRefused(apiCreditsShortReason(maxPages), 402, 'credits_short', { need: maxPages });
      }
    }
    if (payment === 'free-scan') {
      // The caps, under the site's lock so parallel starts cannot all pass (the hourly cap is checked, not locked).
      await tx.query(`select pg_advisory_xact_lock(hashtext('free_scan_host:' || $1))`, [pay.host]);
      const [caps] = await tx.query<{ host_recent: number; global_recent: number }>(FREE_SCAN_CAPS_SQL, [pay.host]);
      if (Number(caps?.host_recent ?? 0) >= FREE_SCANS_PER_HOST_15_MIN) throw new CrawlRefused(FREE_SCAN_HOST_REFUSAL, 429, 'scan_host_limit', { retry_after: 900 });
      if (Number(caps?.global_recent ?? 0) >= freeScansPerHour({ ...process.env, ...env })) throw new CrawlRefused(FREE_SCAN_BUSY_REFUSAL, 429, 'scan_busy', { retry_after: 3600 });
    }

    let runId: string;
    try {
      const json = await spiderCall<{ runId?: unknown }>(env, '/api/crawl/start', {
        workspaceId: input.workspaceId,
        method: 'POST',
        origin: 'api',
        fetchImpl: input.fetchImpl,
        body: {
          url,
          config: {
            maxPages,
            // CVL-872: a crawl over 500 pages stops at 8 hours; a smaller one is sent as it always was.
            ...(crawlSeconds(maxPages) ? { maxSeconds: crawlSeconds(maxPages) } : {}),
            ...(maxDepth === null ? {} : { maxDepth }),
            respectRobots: true,
            skipModelCalls: true,
            excludePatterns: [...SKIP_PATH_PATTERNS],
            // Backlog 59: every stored row (redirects included) counts against the limit.
            strictPageLimit: true,
            // `auto` sends nothing: the spider's own sample decides which pages need a browser.
            ...(payment === 'free-scan' ? { render: 'never' } : render === 'auto' ? {} : { render }),
            // A links crawl is the map, not the audit: no outbound link check, and
            // no page text kept (backlog 78).
            ...(mode === 'links' ? { checkLinks: false, storeMarkup: false } : {}),
            ...(input.maxRedirects === 0 ? { maxRedirects: 0 } : {}),
          },
          // CVL-461 S16 (seo_queue_lanes): the customer API's crawl never waits behind a background one.
          ...lane,
        },
      });
      if (typeof json?.runId !== 'string' || json.runId === '') throw new SpiderError('no run id');
      runId = json.runId;
    } catch (err) {
      const why = err instanceof SpiderError ? err.message : 'the crawl could not be started';
      // The spider's own 400 is a refusal about the TARGET (private, unresolvable).
      const status = err instanceof SpiderError && err.status === 400 ? 400 : 503;
      throw new CrawlRefused(`The crawler did not accept this crawl: ${why}`, status, status === 400 ? 'target_refused' : 'crawler_unavailable');
    }

    const webhookSecret = webhookUrl ? `whsec_${randomBytes(24).toString('base64url')}` : null;
    const rows = await tx.query<CrawlJob>(
      `insert into crawl_jobs (workspace_id, token_id, run_id, url, max_pages, max_depth, mode, render, webhook_url, webhook_secret, free_scan)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       returning ${JOB_COLUMNS}`,
      [input.workspaceId, input.tokenId, runId, url, maxPages, maxDepth, mode, payment === 'free-scan' ? 'never' : render, webhookUrl, webhookSecret, payment === 'free-scan'],
    );
    return { job: rows[0]!, webhookSecret };
  });
  if (payment === 'free-scan') await spendScan(db, scanKey);
  return started;
}

const JOB_COLUMNS = `id, workspace_id, run_id, url, max_pages, max_depth, mode, render, webhook_url, status,
  pages_crawled, bytes_fetched::float8 as bytes_fetched, cpu_seconds::float8 as cpu_seconds, queued_seconds::float8 as queued_seconds, reason,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at,
  to_char(finished_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as finished_at,
  to_char(webhook_sent_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as webhook_sent_at,
  webhook_status, free_scan`;

/* ------------------------------------------------------------------ */
/* Read                                                                */
/* ------------------------------------------------------------------ */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One job, this workspace's only. Another workspace's id is a 404, never a 403. */
export async function findCrawlJob(db: PgDriver, workspaceId: string, jobId: unknown): Promise<CrawlJob> {
  if (typeof jobId !== 'string' || !UUID_RE.test(jobId)) throw new CrawlRefused('no crawl with that id', 404, 'no_such_crawl');
  const rows = await db.query<CrawlJob>(`select ${JOB_COLUMNS} from crawl_jobs where id = $1 and workspace_id = $2`, [jobId, workspaceId]);
  if (!rows[0]) throw new CrawlRefused('no crawl with that id in this workspace', 404, 'no_such_crawl');
  return rows[0];
}

/**
 * Backlog #98: the webhook signing secret stays out of every tool answer, so it
 * never enters a model's context. The REST start reads it here for its own
 * response; anyone else gets a fresh one from `rotateCrawlWebhookSecret`.
 */
export async function crawlWebhookSecret(db: PgDriver, workspaceId: string, jobId: string): Promise<string | null> {
  if (!UUID_RE.test(jobId)) return null;
  const rows = await db.query<{ webhook_secret: string | null }>(
    'select webhook_secret from crawl_jobs where id = $1 and workspace_id = $2', [jobId, workspaceId]);
  return rows[0]?.webhook_secret ?? null;
}

/** A new signing secret for one of this workspace's crawls that has a webhook. The old one stops verifying. */
export async function rotateCrawlWebhookSecret(db: PgDriver, workspaceId: string, jobId: unknown): Promise<string> {
  const job = await findCrawlJob(db, workspaceId, jobId);
  if (!job.webhook_url) throw new CrawlRefused('this crawl has no webhook, so it has no signing secret', 409, 'no_webhook');
  const secret = `whsec_${randomBytes(24).toString('base64url')}`;
  await db.exec('update crawl_jobs set webhook_secret = $3 where id = $1 and workspace_id = $2', [job.id, workspaceId, secret]);
  return secret;
}

export async function listCrawlJobs(db: PgDriver, workspaceId: string, limit = 20): Promise<CrawlJob[]> {
  return db.query<CrawlJob>(
    `select ${JOB_COLUMNS} from crawl_jobs where workspace_id = $1 order by created_at desc limit $2`,
    [workspaceId, Math.min(Math.max(1, limit), 100)],
  );
}

/**
 * S6 (D8) — the crawler's `metering` ({bytes, cpuSeconds, …}) as the two
 * figures stored per crawl. Anything missing or malformed is null — "not
 * reported" — never a zero. `apps/web/seo-audit-poll.mjs` reads it the same way.
 */
export function crawlMetering(raw: unknown): { bytes: number | null; cpuSeconds: number | null } {
  const m = (raw && typeof raw === 'object' ? raw : {}) as { bytes?: unknown; cpuSeconds?: unknown };
  const ok = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  return { bytes: ok(m.bytes) ? Math.round(m.bytes as number) : null, cpuSeconds: ok(m.cpuSeconds) ? (m.cpuSeconds as number) : null };
}

/**
 * The robots.txt result the crawler recorded for a run (backlog 77): status,
 * outcome, whether the start URL was allowed, sitemaps, crawl-delay. Null when
 * the run never read it or the crawler does not answer — never a guess.
 */
export async function crawlRobots(env: SpiderEnv, job: Pick<CrawlJob, 'run_id' | 'workspace_id'>, fetchImpl?: typeof fetch): Promise<unknown> {
  return (await crawlRunFacts(env, job, fetchImpl)).robots;
}

/**
 * The run's robots.txt result and, CVL-444 S6, why it stopped: the crawler's failure reason ('timed-out',
 * 'site-unreachable', …) when it failed or read nothing. One read of the run; each null when not recorded or the
 * crawler does not answer.
 */
export async function crawlRunFacts(env: SpiderEnv, job: Pick<CrawlJob, 'run_id' | 'workspace_id'>, fetchImpl?: typeof fetch): Promise<{ robots: unknown; failureReason: string | null }> {
  try {
    const json = await spiderCall<{ robots?: unknown; failure?: { reason?: unknown } | null }>(env, `/api/crawl/runs/${encodeURIComponent(job.run_id)}`, {
      workspaceId: job.workspace_id,
      fetchImpl,
      timeoutMs: 15_000,
    });
    const reason = json.failure?.reason;
    return { robots: json.robots ?? null, failureReason: typeof reason === 'string' ? reason : null };
  } catch {
    return { robots: null, failureReason: null };
  }
}

/**
 * Ask the spider where a running job stands and write it down. A finished job
 * is not asked again. Errors talking to the spider leave the row as it was.
 */
export async function refreshCrawlJob(db: PgDriver, env: SpiderEnv, job: CrawlJob, fetchImpl?: typeof fetch, opts: { store?: boolean } = {}): Promise<CrawlJob> {
  if (job.status !== 'running') return job;
  let run: { status?: string; pagesCrawled?: number; summary?: string | null } | undefined;
  let metering: unknown = null;
  let queued: number | null = null;
  try {
    const json = await spiderCall<{ run?: typeof run; metering?: unknown; queuedSeconds?: unknown }>(env, `/api/crawl/runs/${encodeURIComponent(job.run_id)}`, {
      workspaceId: job.workspace_id,
      fetchImpl,
      timeoutMs: 15_000,
    });
    run = json.run;
    metering = json.metering ?? null;
    // CVL-461 S16: the crawler's own figure (SPIDER_QUEUE_LANES), kept once known.
    queued = typeof json.queuedSeconds === 'number' && Number.isFinite(json.queuedSeconds) && json.queuedSeconds >= 0 ? json.queuedSeconds : null;
  } catch (err) {
    if (err instanceof SpiderError && err.status === 404) {
      run = { status: 'failed', pagesCrawled: job.pages_crawled ?? 0, summary: 'the crawler no longer holds this run' };
    } else {
      return job;
    }
  }
  const spiderStatus = String(run?.status ?? 'running');
  const status: CrawlJobStatus = spiderStatus === 'done' ? 'done'
    : spiderStatus === 'cancelled' ? 'cancelled'
      : spiderStatus === 'failed' || spiderStatus === 'interrupted' ? 'failed'
        : 'running';
  const pages = Number.isFinite(Number(run?.pagesCrawled)) ? Number(run?.pagesCrawled) : null;
  const cost = status === 'running' ? { bytes: null, cpuSeconds: null } : crawlMetering(metering);
  const rows = await db.query<CrawlJob>(
    `update crawl_jobs
        set status = $3, pages_crawled = $4,
            finished_at = case when $3 <> 'running' then coalesce(finished_at, now()) else null end,
            reason = case when $3 in ('failed', 'cancelled') then $5 else reason end,
            bytes_fetched = coalesce($6::bigint, bytes_fetched), cpu_seconds = coalesce($7::numeric, cpu_seconds),
            queued_seconds = coalesce($8::numeric, queued_seconds)
      where id = $1 and workspace_id = $2
      returning ${JOB_COLUMNS}`,
    [job.id, job.workspace_id, status, pages, status === 'failed' ? (run?.summary ?? 'the crawl did not finish') : null, cost.bytes, cost.cpuSeconds, queued],
  );
  // CVL-616: the findings are written the moment the run is done, with the SEO reports door's function, so a run
  // nobody opens before the crawler drops it is still kept. A crawler that does not answer leaves them for the first
  // open; a failed write is logged by storeCrawlSummary. `store: false` skips it (the sweep past its deadline).
  if (rows[0]?.status === 'done' && opts.store !== false) {
    const answer = await spiderCall<unknown>(env, `/api/crawl/status?runId=${encodeURIComponent(job.run_id)}&limit=1`, { workspaceId: job.workspace_id, fetchImpl, timeoutMs: 30_000 })
      .catch(() => null);
    if (answer) await storeCrawlSummary((sql, params) => db.query(sql, params), job.workspace_id, job.id, answer);
  }
  return rows[0] ?? job;
}

/** Bytes of one crawled page's screenshot, from the spider. */
export async function crawlScreenshot(
  env: SpiderEnv,
  input: { workspaceId: string; runId: string; url: string; fetchImpl?: typeof fetch },
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const base = spiderBase(env);
  const token = spiderToken(env);
  if (!base || !token) throw new CrawlRefused('The crawler is not configured on this deployment.', 503, 'crawler_unavailable');
  const q = `runId=${encodeURIComponent(input.runId)}&url=${encodeURIComponent(input.url)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40_000);
  try {
    const res = await (input.fetchImpl ?? fetch)(`${base}/api/crawl/screenshot?${q}`, {
      headers: { authorization: `Bearer ${token}`, [WORKSPACE_HEADER]: input.workspaceId },
      signal: controller.signal,
    });
    if (res.status === 404) throw new CrawlRefused('that page is not in this crawl — read the page list for the urls it holds', 404, 'no_such_page');
    if (res.status === 429) throw new CrawlRefused('screenshots are busy — try again in a few seconds', 429, 'rate_limited', { bucket: 'screenshot', retry_after: 5 });
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string };
      throw new CrawlRefused(`the page could not be shot: ${body.error ?? `HTTP ${res.status}`}`, res.status === 400 ? 400 : 503, 'screenshot_failed');
    }
    return { bytes: new Uint8Array(await res.arrayBuffer()), mimeType: res.headers.get('content-type') ?? 'image/jpeg' };
  } catch (err) {
    if (err instanceof CrawlRefused) throw err;
    throw new CrawlRefused('the crawler did not answer for the screenshot', 503, 'crawler_unavailable');
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* Webhooks                                                            */
/* ------------------------------------------------------------------ */

/** `t=<unix>,v1=<hex hmac-sha256 of "<t>.<body>">` — the header a receiver checks. */
export function signWebhook(secret: string, body: string, at = Math.floor(Date.now() / 1000)): string {
  return `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}`;
}

export function webhookBody(job: CrawlJob): string {
  return JSON.stringify({
    type: 'crawl.finished',
    crawl_id: job.id,
    url: job.url,
    status: job.status,
    pages_crawled: job.pages_crawled,
    finished_at: job.finished_at,
    ...(job.reason ? { reason: job.reason } : {}),
  });
}

/** CVL-616: how long one sweep stores finished runs' findings before it leaves the rest to their first open. */
export const STORE_DEADLINE_MS = 60_000;

/**
 * The sweep: refresh running jobs — every one, webhook or not (S6: a finished
 * crawl must stop holding the workspace's one running slot, and its metering
 * is written as it closes) — then POST each finished
 * one's webhook once. Called by the cron and, cheaply, after a status read.
 * Redirects are NOT followed and the address is re-checked at send time, so a
 * hostname that turned private since the start reaches nothing.
 */
export async function sweepCrawlWebhooks(
  db: PgDriver,
  env: SpiderEnv,
  opts: { fetchImpl?: typeof fetch; resolve?: typeof lookup; limit?: number; workspaceId?: string } = {},
): Promise<{ refreshed: number; sent: number; failed: number }> {
  const limit = opts.limit ?? 25;
  const scope = opts.workspaceId ? 'and workspace_id = $2' : '';
  const params: unknown[] = opts.workspaceId ? [limit, opts.workspaceId] : [limit];
  const running = await db.query<CrawlJob>(
    `select ${JOB_COLUMNS} from crawl_jobs
      where status = 'running' ${scope}
      order by created_at limit $1`,
    params,
  );
  // CVL-616: storing a finished run's findings asks the crawler (up to 30 s each): past STORE_DEADLINE_MS of this sweep
  // the rest are refreshed without it, and their first open stores them.
  const started = Date.now();
  for (const job of running) await refreshCrawlJob(db, env, job, opts.fetchImpl, { store: Date.now() - started < STORE_DEADLINE_MS });

  const due = await db.query<CrawlJob & { webhook_secret: string }>(
    `select ${JOB_COLUMNS}, webhook_secret from crawl_jobs
      where status <> 'running' and webhook_url is not null and webhook_sent_at is null
        and webhook_attempts < ${WEBHOOK_MAX_ATTEMPTS} ${scope}
      order by finished_at limit $1`,
    params,
  );
  let sent = 0;
  let failed = 0;
  for (const job of due) {
    let status = 0;
    try {
      const target = await checkWebhookUrl(job.webhook_url, opts.resolve);
      const body = webhookBody(job);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      try {
        // SEC-03: pinnedFetch re-judges the connect-time address (DNS rebinding).
        const res = await (opts.fetchImpl ?? (pinnedFetch as typeof fetch))(target, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'content-type': 'application/json', 'convertlyft-signature': signWebhook(job.webhook_secret, body), 'user-agent': 'Convertlyft-Webhooks/1' },
          body,
          signal: controller.signal,
        });
        status = res.status;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      status = 0;
    }
    const ok = status >= 200 && status < 300;
    if (ok) sent++;
    else failed++;
    await db.exec(
      `update crawl_jobs set webhook_attempts = webhook_attempts + 1, webhook_status = $2,
              webhook_sent_at = case when $3 then now() else webhook_sent_at end
        where id = $1`,
      [job.id, status, ok],
    );
  }
  return { refreshed: running.length, sent, failed };
}
