import { queueLaneBody } from '../queue-lane';
import type { PgDriver } from '../driver';
import { hasSpider, runningCrawl, type SpiderEnv } from '../spider-crawl';

/**
 * VISITED ADDRESSES NO CRAWL HAS READ, READ ON PURPOSE (Page types epic PT11; migration 0318).
 *
 * An address visitors reach that no crawl read has no store row: the Paths report and the room count it
 * as Not sorted yet, "seen in visits only". After the page-types job types a site crawl, it sends the
 * most visited of them (over the room's 30 days) to the crawler as ONE LIST CRAWL — the SEO room's own
 * path, startSpiderCrawl with `listUrls`, recorded as `seo_audit_runs.source = 'list'` — and types that
 * crawl when it lands (pendingCrawls, kind 'list').
 *
 *   - ONLY THE SITE'S OWN ADDRESSES. A tracked path is whatever a visitor's browser (or anyone holding
 *     the public key) sent: `//other.host/x` or `https://other.host/y` would point the crawler at any
 *     site. Every address is built from its PATH KEY (cvl_page_path_key: a path, double slashes
 *     collapsed) on the site's origin, and any whose origin is not the site's is dropped.
 *   - At most VISITED_CRAWL_LIMIT addresses; each asked for at most once in VISITED_CRAWL_COOLDOWN_DAYS
 *     days, whatever came of it (page_type_crawl_asks). The claim COMMITS before the crawler is called,
 *     so two passes can never send one address twice; a crawler that refuses gets the claim back.
 *   - The crawl carries the owner's saved robots.txt and rewrite rules, as the SEO room's list crawl
 *     does (cvl_site_crawl_access, 0318: the job's role reads nothing else of seo_site_access).
 *   - Never the crawl API (crawl_jobs): that door is for any public address, not the workspace's site.
 *   - It costs the customer nothing: 0265's page meter charges `source = 'app'` crawls only, and the
 *     crawler is asked for no model calls (`skipModelCalls`), so the poll's model meter has nothing to
 *     charge. The crawler's own time is ours. It is recorded through cvl_record_job_list_crawl, which
 *     fixes every column but the workspace and the run id.
 *   - It does not hold the owner's crawl back (RUNNING_CRAWL_SQL leaves the job's own list crawls out),
 *     and nothing is sent while another crawl of the site runs (the owner's, or one of the job's own),
 *     for a site with a saved login, without a site address or a crawler, or with nothing to ask.
 */

export const VISITED_CRAWL_LIMIT = 50;
export const VISITED_CRAWL_COOLDOWN_DAYS = 7;

export interface StartListArgs {
  ws: string;
  url: string;
  maxPages: number;
  listUrls: string[];
  /** The owner's saved robots.txt and rewrite rules, in the crawler's shape. */
  rules: Record<string, unknown>;
  /** Never one: a site with a saved login is never sent from here. */
  login: null;
  skipModelCalls: true;
  /** CVL-461 S16 (seo_queue_lanes): a page-type crawl waits behind the owner's own. */
  lane?: 'background';
}

export interface SiteRulesRow {
  custom_robots_txt: string | null;
  url_rewrite: unknown;
}

export interface VisitedCrawlDeps {
  /** apps/web/page-types-sql.mjs VISITED_UNSORTED_SQL: ($1 workspace, $2 limit, $3 cooldown days). */
  unsortedSql: string;
  /** apps/web/seo-spider-client.mjs startSpiderCrawl: the SEO room's list-crawl door. */
  startList: (env: SpiderEnv, args: StartListArgs) => Promise<{ runId: string }>;
  /** apps/web/seo-site-access.mjs stagingConfig: the saved rules, checked, in the crawler's shape. */
  siteRules: (row: SiteRulesRow) => Record<string, unknown>;
}

export type VisitedCrawlSkip = 'no_crawler' | 'no_site' | 'crawl_running' | 'saved_login' | 'nothing_to_ask';

export interface VisitedCrawlResult {
  queued: number;
  runId: string | null;
  skipped: VisitedCrawlSkip | null;
}

const skip = (skipped: VisitedCrawlSkip): VisitedCrawlResult => ({ queued: 0, runId: null, skipped });

/** One of the job's own list crawls still running (the bound is RUNNING_CRAWL_SQL's three hours). */
const OWN_RUNNING_SQL = `select 1 from seo_audit_runs r
  where r.workspace_id = $1 and r.provider = 'spider' and r.status = 'posted' and r.source = 'list'
    and r.started_at > now() - interval '3 hours'
    and exists (select 1 from page_type_crawl_asks a where a.workspace_id = $1 and a.run_id = r.task_id)`;

/**
 * The site's address for a path key, or null when it would not be on the site. A URL parser reads a
 * backslash as a slash and drops tabs and newlines, so `/\host` or `/<tab>/host` would become `//host`:
 * such keys are refused outright, and anything that still resolves elsewhere is dropped.
 */
export function onSite(pathKey: string, origin: string): string | null {
  if (!pathKey.startsWith('/') || pathKey.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(pathKey)) return null;
  try {
    const u = new URL(pathKey, origin);
    return u.origin === origin ? u.href : null;
  } catch {
    return null;
  }
}

/** Send the most visited unread addresses of one workspace to the crawler, once. Throws when the crawler refuses. */
export async function queueVisitedCrawl(db: PgDriver, env: SpiderEnv, ws: string, deps: VisitedCrawlDeps): Promise<VisitedCrawlResult> {
  if (!hasSpider(env)) return skip('no_crawler');
  const [site] = await db.query<{ site_url: string | null }>(`select site_url from workspaces where id = $1`, [ws]);
  let origin: string;
  try {
    const u = new URL(String(site?.site_url ?? '').trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return skip('no_site');
    origin = u.origin;
  } catch {
    return skip('no_site');
  }
  if (await runningCrawl(db, ws)) return skip('crawl_running');
  if ((await db.query(OWN_RUNNING_SQL, [ws])).length > 0) return skip('crawl_running');
  const [access] = await db.query<SiteRulesRow & { has_login: boolean }>(`select * from public.cvl_site_crawl_access($1::uuid)`, [ws]);
  if (access?.has_login) return skip('saved_login');

  const wanted = (await db.query<{ path_key: string }>(deps.unsortedSql, [ws, VISITED_CRAWL_LIMIT, VISITED_CRAWL_COOLDOWN_DAYS]))
    .map((w) => ({ key: w.path_key, url: onSite(w.path_key, origin) }))
    .filter((w): w is { key: string; url: string } => w.url !== null);
  if (wanted.length === 0) return skip('nothing_to_ask');

  // The claim commits first: a second pass sees it, whatever happens to the call below.
  const claimed = new Set((await db.query<{ path_key: string }>(
    `insert into page_type_crawl_asks (workspace_id, path_key, run_id, asked_at)
     select $1, k, '', now() from unnest($2::text[]) k
     on conflict (workspace_id, path_key) do update set run_id = excluded.run_id, asked_at = excluded.asked_at
       where page_type_crawl_asks.asked_at <= now() - make_interval(days => $3)
     returning path_key`,
    [ws, wanted.map((w) => w.key), VISITED_CRAWL_COOLDOWN_DAYS],
  )).map((r) => r.path_key));
  const listUrls = wanted.filter((w) => claimed.has(w.key)).map((w) => w.url);
  if (listUrls.length === 0) return skip('nothing_to_ask');

  let runId: string;
  try {
    ({ runId } = await deps.startList(env, {
      ws, url: origin, maxPages: listUrls.length, listUrls, rules: access ? deps.siteRules(access) : {}, login: null, skipModelCalls: true,
      ...(await queueLaneBody(db, 'background')),
    }));
  } catch (error) {
    // Refused: the claim is given back, so the next pass may ask again.
    await db.exec(
      `update page_type_crawl_asks set asked_at = '-infinity' where workspace_id = $1 and run_id = '' and path_key = any($2::text[])`,
      [ws, [...claimed]],
    );
    throw error;
  }
  await db.transaction(async (tx) => {
    await tx.query(`select public.cvl_record_job_list_crawl($1::uuid, $2)`, [ws, runId]);
    await tx.exec(
      `update page_type_crawl_asks set run_id = $2 where workspace_id = $1 and run_id = '' and path_key = any($3::text[])`,
      [ws, runId, [...claimed]],
    );
  });
  return { queued: listUrls.length, runId, skipped: null };
}
