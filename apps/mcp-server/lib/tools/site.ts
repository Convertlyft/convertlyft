/**
 * THE SITE ITSELF — what is on the pages, and the verb that reads them.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * answered "I cannot read your live pages from here". The spider crawls the
 * site and stores every page's HTML, title, H1, description and text; no
 * reading exposed any of it. And "Run a full crawl for me" was answered "I
 * can run it, but I can't start jobs in your workspace without access" —
 * the crawl verb that later shipped hands an `execute` frame to the browser,
 * so it works from the chat and from no other door.
 *
 * THE SPIDER NEEDS NOTHING A BROWSER HOLDS: a crawler token and a workspace
 * header, both server-side. So these run in-process through
 * `packages/db/src/spider-crawl.ts` and work identically from the chat, the
 * MCP door and `POST /api/ask`.
 *
 * NOTHING HERE COMPUTES A FACT ABOUT THE SITE. Rows and words are the spider's
 * own; the counts are the spider's. `cvl_site_pages` is row-shaped with the
 * path beside the url so the narration can name a page without a numeral,
 * and `cvl_page_content` returns the page's text — which the citation gate
 * then treats as a TEXT reading, quoted whole or not at all.
 */
import { DEFAULT_CRAWL_PAGES, MAX_CRAWL_PAGES, crawlPageContent, crawlPages, hasSavedLogin, latestCrawl, SpiderError, startSiteCrawl, type CrawlPageRow, type LatestCrawl } from '../../../../packages/db/src/spider-crawl';
import { isFlagOn } from '../../../../packages/db/src/runtime-flags';
import { crawlExtras, crawlPages as crawlPagesFor, ONE_CRAWL_CONFIG_FLAG } from '../../../web/seo-crawl-config.mjs';
import { crawlCharge } from '../../../../packages/db/src/plans';
import { pagesLeftOf } from './crawl-usage';
import { spec, ToolFailure, type McpTool, type ToolContext } from '../registry';
import { auditSplit, compactIssues, renderedOf } from './page-issues';
import { pageDecisions } from './page-decisions';
import { decodeCursor, encodeCursor, readLimit } from './paging';
import { dryRun, holdToConfirmCost } from './spend';
import { isCrawlPage } from '../../../../packages/db/src/page-types/path-key';
import { pageTypeLookup, readTypeFilter, type PageTypeField } from './page-types';
import { renderedBecause } from '../../../web/seo-render-reasons.mjs';
import { isAskStepCaller } from '../../../../packages/db/src/ask-step-credential';

/** The env the spider client reads — process.env on the deploy, the
 *  credentials file underneath on a developer machine. Loaded lazily for the
 *  same reason `tools/ask.ts` loads its engine lazily: a static import from
 *  the connect-server here closes a module cycle through the catalogue. */
export async function spiderEnv() {
  const { resolveEnv } = await import('../../../connect-server/lib/config.ts');
  return resolveEnv();
}

const PAGE_ROWS = 60;

/**
 * CVL-446 #24: how old the crawl a page read comes from, in words, so a reader knows the live site may have moved on
 * since (our own run: 7 page titles had changed between the crawl and the read). Whole UTC days since it finished
 * (or started, while it runs). Never a guess about whether the site changed.
 */
export function crawlAge(latest: Pick<LatestCrawl, 'startedAt' | 'finishedAt'>, now: Date = new Date()): { as_of: string; days_old: number; sentence: string } | null {
  const at = latest.finishedAt ?? latest.startedAt;
  const ms = at ? Date.parse(at) : NaN;
  if (Number.isNaN(ms)) return null;
  const day = new Date(ms).toISOString().slice(0, 10);
  const days = Math.floor((Date.parse(now.toISOString().slice(0, 10)) - Date.parse(day)) / 86_400_000);
  // A crawl dated after today is a bad clock, not "today": no age is said.
  if (days < 0) return null;
  const when = days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
  return { as_of: day, days_old: days, sentence: `Read from the crawl of ${day} (${when}); the live page may have changed since. cvl_run_crawl starts a new crawl (dry_run: true says what it uses).` };
}

/** The page limit the crawl was started with, from the spider's own run record, or null. */
export function crawlPageLimit(latest: Pick<LatestCrawl, 'summary'>): number | null {
  const run = (latest.summary?.run ?? null) as { maxPages?: unknown; config?: { maxPages?: unknown } } | null;
  const n = Number(run?.maxPages ?? run?.config?.maxPages);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}` || '/';
  } catch {
    return url;
  }
}

export const runCrawl: McpTool = {
  ...spec('cvl_run_crawl'),
  async run(ctx: ToolContext, args: Record<string, unknown>) {
    // CVL-461 S18 (seo_one_crawl_config): the crawl the room's button starts — unasked, the saved page cap; and the
    // room's rules and Search Console seeds, built where the button builds them. Never a login: a site with one is
    // refused below (startSiteCrawl), and its secret is not read on this door.
    const same = await isFlagOn(ctx.db as never, ONE_CRAWL_CONFIG_FLAG);
    const pool = { query: async (sql: string, p?: unknown[]) => ({ rows: await ctx.db.query(sql, p) }) };
    // #90: the most a crawl uses is its page cap, at 1 credit a page (startSiteCrawl's own clamp).
    const pages = same
      ? await crawlPagesFor(pool, ctx.workspaceId, { asked: args.max_pages, oneConfig: true })
      : Math.min(Math.max(1, Math.trunc(Number(args.max_pages) || DEFAULT_CRAWL_PAGES)), MAX_CRAWL_PAGES);
    // 0331: pages inside what is left of the plan's month are free; the same rule the room's price line uses.
    const pagesLeft = await pagesLeftOf(ctx);
    const credits = crawlCharge(pages, pagesLeft);
    if (args.dry_run === true) return dryRun(ctx, 'cvl_run_crawl', { max_pages: pages, pages_left_this_month: pagesLeft });
    holdToConfirmCost(args, credits);
    const env = await spiderEnv();
    let extras: { rules?: Record<string, unknown>; gscSeeds?: string[]; verifiedOwner?: boolean } | undefined;
    if (same && !(await hasSavedLogin(ctx.db, ctx.workspaceId))) {
      const [w] = await ctx.db.query<{ site_url: string | null }>('select site_url from workspaces where id = $1', [ctx.workspaceId]);
      let origin: string | null = null;
      try { origin = w?.site_url ? new URL(w.site_url.trim()).origin : null; } catch { origin = null; }
      const built = origin ? await crawlExtras(pool, process.env, ctx.workspaceId, origin, pages, { login: false }) : null;
      // S43: a site its owner proved in Search Console crawls at the verified pace, as the room's button sends it.
      if (built && 'rules' in built) extras = { rules: built.rules, gscSeeds: built.gsc.seeds, ...(built.gsc.verified === true ? { verifiedOwner: true } : {}) };
    }
    const out = await startSiteCrawl(ctx.db, env, {
      workspaceId: ctx.workspaceId,
      // CVL-723: an Ask step's crawl (the in-process seat's, or a step credential's) follows no redirect.
      ...((await isAskStepCaller(ctx.db as never, ctx.credential, ctx.principal.kind)) ? { maxRedirects: 0 as const } : {}),
      maxPages: same ? pages : typeof args.max_pages === 'number' ? args.max_pages : undefined,
      ...(extras ? { extras } : {}),
      // S40 — the in-app chat is a person in the product; a personal access
      // token is an outside client on the MCP door or the API.
      origin: ctx.principal.kind === 'ask' ? 'app' : 'mcp',
      // CVL-482 1.13: a crawl asked for on a token is a person's: its SEO chain runs at once, not once a day.
      requestedBy: 'user',
    });
    if (!out.ok) throw new ToolFailure(out.reason, { code: 'crawl_refused' });
    return {
      evidence: 'measured' as const,
      run_id: out.runId,
      url: out.url,
      max_pages: out.maxPages,
      status: 'running',
      note: 'The crawl is running now. The SEO tab follows it as pages land; the site readings answer from it once it finishes.',
      // D15: the owner stays where they are; the page carries them to it.
      applied: {
        surface: 'seo',
        url: `#/seo?ws=${encodeURIComponent(ctx.workspaceId)}&tab=audit`,
        summary: `Crawling ${out.url} — up to ${out.maxPages.toLocaleString('en-US')} pages.`,
      },
    };
  },
};

async function newestCrawl(ctx: ToolContext) {
  const latest = await latestCrawl(ctx.db, ctx.workspaceId);
  if (!latest) {
    throw new ToolFailure(
      'This site has never been crawled, so there are no pages to read. Run cvl_run_crawl first; it takes a few minutes, or hours for thousands of pages.',
      { code: 'never_crawled' },
    );
  }
  return latest;
}

export const sitePages: McpTool = {
  ...spec('cvl_site_pages'),
  async run(ctx: ToolContext, args: Record<string, unknown>) {
    const type = readTypeFilter(args);
    const env = await spiderEnv();
    const latest = await newestCrawl(ctx);
    // PT18: each row's type from the store, joined on the path key.
    const typeOf = await pageTypeLookup(ctx);
    if (type !== null) return typedPages(env, ctx, latest, type, typeOf, args);
    // Backlog 115: 100 rows is the most that fits the door's 25k-token ceiling with long titles.
    const limit = readLimit(args.limit, PAGE_ROWS, 100);
    const offset = decodeCursor(args.cursor);
    // Backlog 59: never more rows than the crawl's page limit — those are not
    // listed and not charged (0245 bills least(rows, limit)).
    const cap = crawlPageLimit(latest);
    const want = cap === null ? limit : Math.max(0, Math.min(limit, cap - offset));
    const read = want > 0
      ? await crawlPages(env, { workspaceId: ctx.workspaceId, runId: latest.runId, limit: want, offset })
      : { total: (await crawlPages(env, { workspaceId: ctx.workspaceId, runId: latest.runId, limit: 1, offset: 0 })).total, rows: [] };
    const stored = read.total;
    const total = cap === null ? stored : Math.min(stored, cap);
    // CVL-399 item 11: a file the crawl fetched (/llms.txt, /openapi.json, /.well-known/*.json) is not listed as a
    // page; the cursor still walks the rows, and how many were left out is said.
    const held = read.rows.slice(0, want);
    const graph = linkGraphOf(latest);
    const pages = held.filter(isCrawlPage).map((r) => ({ ...pageRowOf(r, typeOf), ...linksOfRow(graph, r) }));
    const more = offset + held.length < total;
    return {
      // INDEXED, NOT MEASURED. `measured` means this site's own visitors did
      // something, counted by our tag. These rows are what our crawler saw
      // when it read the site — G2-Q6 puts a crawl fact in `indexed`, and
      // `cvl_seo_audit` already labelled it that way while this tool did not.
      // One class name meaning two things across two tools is the defect.
      evidence: 'indexed' as const,
      run_id: latest.runId,
      crawled_at: latest.startedAt,
      crawl_status: latest.status,
      crawl_age: crawlAge(latest),
      // ROWS, NOT PAGES (S8). This is COUNT(*) over what the crawl stored,
      // and a crawl stores what it fetched: documents, yes, and also the PDF
      // somebody linked to, the /agents.md an agent reads, every redirect.
      // Named `total` beside a list called `pages`, it told an agent — and
      // through it an owner — that a 48-page site has 51 pages.
      rows: total,
      total,
      pages,
      truncated: more,
      next_cursor: more ? encodeCursor(offset + held.length) : null,
      words_counted: 'words is the whole visible page, as the crawl counted it; cvl_page_content reports the same figure.',
      files_left_out: held.length - pages.length,
      ...(cap !== null ? { page_limit: cap } : {}),
      ...(cap !== null && stored > cap ? { rows_over_limit: stored - cap } : {}),
      ...(latest.status === 'posted'
        ? { limit: 'This crawl is still running, so the list is what has landed so far, not the whole site.' }
        : latest.status === 'failed'
          ? { limit: 'The newest crawl did not finish, so this is a partial read. Run cvl_run_crawl again.' }
          : cap !== null && stored > cap
            ? { limit: `The crawler stored ${stored - cap} row(s) past this crawl's limit of ${cap}; they are not listed and not charged.` }
            : more
              ? {
                limit: `${total - offset - held.length} more row(s) after these; pass next_cursor for them. `
                  + 'A row is anything the crawl fetched — a page, a redirect, a PDF, an agents.md — '
                  + 'so this is not a page count.',
              }
              : {}),
    };
  },
};

/**
 * CVL-463 (10-24 comment 3): the crawl's own link graph as stored with it (summary.links, seo-spider-readers.mjs
 * linkGraphOf), so "which pages does nothing link to" needs no script. Its keys are the crawler's own row urls
 * (analysis.ts LINK GRAPH). Null for a crawl that kept none (one still running, an older provider): then no row
 * carries the keys, rather than a 0 nothing measured.
 */
function linkGraphOf(latest: LatestCrawl): { inlinks: Record<string, unknown>; orphans: Set<string>; unproven: Set<string> } | null {
  const links = (latest.summary?.links ?? null) as { inlinks?: unknown; orphans?: unknown; orphansUnverified?: unknown } | null;
  if (!links || typeof links.inlinks !== 'object' || links.inlinks === null) return null;
  const set = (v: unknown) => new Set(Array.isArray(v) ? v.map(String) : []);
  return { inlinks: links.inlinks as Record<string, unknown>, orphans: set(links.orphans), unproven: set(links.orphansUnverified) };
}

/**
 * in_links: links to the page from other pages the crawl read, as the room counts them. orphan: the crawler's own
 * verdict, true only when it proved it (its `orphans`), null when it could not tell on this crawl (`orphansUnverified`).
 * Only on a 2xx row: the graph holds only pages the crawler read, so a redirect or an error page would read 0.
 */
function linksOfRow(graph: ReturnType<typeof linkGraphOf>, r: CrawlPageRow): { in_links?: number; orphan?: boolean | null } {
  if (!graph || r.statusCode < 200 || r.statusCode >= 300) return {};
  const from = graph.inlinks[r.url];
  return { in_links: typeof from === 'number' ? from : Array.isArray(from) ? from.length : 0, orphan: graph.orphans.has(r.url) ? true : graph.unproven.has(r.url) ? null : false }; // CVL-872 S6: counts
}

/** One crawled row as cvl_site_pages lists it, with its page type (PT18). */
function pageRowOf(r: CrawlPageRow, typeOf: (url: string) => PageTypeField | null) {
  return {
    url: r.url,
    path: pathOf(r.url),
    status: r.statusCode,
    title: r.title ?? null,
    h1: r.h1 ?? null,
    description: r.description ?? null,
    words: r.wordCount ?? null,
    issues: r.issueCount ?? 0,
    worst: r.worstSeverity ?? null,
    indexable: Boolean(r.indexable) && isCrawlPage(r), // CVL-399: a file is never an indexable page
    page_type: typeOf(r.url),
  };
}

/**
 * cvl_site_pages narrowed to one page type (PT18). The type lives in our store and the rows on the
 * crawler, so the crawl is read whole (at most MAX_CRAWL_PAGES rows; CVL-872: 500 a call, crawlPages' most) and
 * narrowed here; the cursor pages the narrowed list.
 */
async function typedPages(
  env: Awaited<ReturnType<typeof spiderEnv>>,
  ctx: ToolContext,
  latest: LatestCrawl,
  type: string,
  typeOf: (url: string) => PageTypeField | null,
  args: Record<string, unknown>,
) {
  const cap = crawlPageLimit(latest);
  const want = Math.min(cap ?? MAX_CRAWL_PAGES, MAX_CRAWL_PAGES);
  const rows: CrawlPageRow[] = [];
  while (rows.length < want) {
    const read = await crawlPages(env, { workspaceId: ctx.workspaceId, runId: latest.runId, limit: want - rows.length, offset: rows.length });
    rows.push(...read.rows);
    if (!read.rows.length || rows.length >= read.total) break;
  }
  // CVL-463 (parked "after #1833"): the same in_links and orphan as the unnarrowed list, from the same stored graph.
  const graph = linkGraphOf(latest);
  const matching = rows.slice(0, want).filter(isCrawlPage).map((r) => ({ ...pageRowOf(r, typeOf), ...linksOfRow(graph, r) }))
    .filter((p) => p.page_type?.type === type);
  const limit = readLimit(args.limit, PAGE_ROWS, 100);
  const offset = decodeCursor(args.cursor);
  const pages = matching.slice(offset, offset + limit);
  const more = offset + pages.length < matching.length;
  return {
    evidence: 'indexed' as const,
    run_id: latest.runId,
    crawled_at: latest.startedAt,
    crawl_status: latest.status,
    type,
    rows: matching.length,
    total: matching.length,
    pages,
    truncated: more,
    next_cursor: more ? encodeCursor(offset + pages.length) : null,
    words_counted: 'words is the whole visible page, as the crawl counted it; cvl_page_content reports the same figure.',
    ...(cap !== null ? { page_limit: cap } : {}),
    ...(latest.status === 'posted'
      ? { limit: 'This crawl is still running, so the list is what has landed so far, not the whole site.' }
      : latest.status === 'failed'
        ? { limit: 'The newest crawl did not finish, so this is a partial read. Run cvl_run_crawl again.' }
        : {}),
  };
}

async function siteUrlOf(ctx: ToolContext): Promise<string | null> {
  const site = await ctx.db.query<{ site_url: string | null }>(`select site_url from workspaces where id = $1`, [ctx.workspaceId]);
  return site[0]?.site_url ?? null;
}

/** CVL-610: the addresses a path may be stored under, in the order asked: the site's own host, then its apex/www twin. */
function pathUrls(siteUrl: string | null, path: string): string[] {
  const rest = path.startsWith('/') ? path : `/${path}`;
  if (!siteUrl) return [rest];
  const site = new URL(siteUrl);
  const twin = site.hostname.startsWith('www.') ? site.hostname.slice(4) : `www.${site.hostname}`;
  return [`${site.origin}${rest}`, `${site.protocol}//${twin}${site.port ? `:${site.port}` : ''}${rest}`];
}

/** CVL-721: a full url as given, then on its apex/www twin when its host is the site's own (either one); any other host as
 *  given only. The twin keeps the url's protocol, port, path and query. */
function fullUrls(siteUrl: string | null, url: string): string[] {
  let given: URL, site: URL;
  try { given = new URL(url); site = new URL(siteUrl ?? ''); } catch { return [url]; }
  const bare = (host: string) => host.replace(/^www\./, '');
  if (bare(given.hostname) !== bare(site.hostname)) return [url];
  const twin = new URL(url);
  twin.hostname = given.hostname.startsWith('www.') ? bare(given.hostname) : `www.${given.hostname}`;
  return [url, twin.toString()];
}

/** The first address the crawl holds; a 404 on every one is the first one's 404. */
async function firstStored<T>(urls: string[], read: (url: string) => Promise<T>): Promise<T> {
  let missed: unknown = null;
  for (const u of urls) {
    try {
      return await read(u);
    } catch (error) {
      if (!(error instanceof SpiderError && error.status === 404)) throw error;
      missed ??= error;
    }
  }
  throw missed;
}

export const pageContent: McpTool = {
  ...spec('cvl_page_content'),
  async run(ctx: ToolContext, args: Record<string, unknown>) {
    const path = typeof args.path === 'string' ? args.path.trim() : '';
    if (path === '') throw new ToolFailure('path is required — the page to read, as its path like /pricing or its full url.', { code: 'bad_path' });
    const env = await spiderEnv();
    const latest = await newestCrawl(ctx);
    // A path is resolved against the crawled site; a full url is taken as
    // given. Both end up as the exact url the spider stored. CVL-610: a site
    // that redirects apex -> www (or back) is stored under the other host, so a
    // path is asked of the site's address, then of its apex/www twin, and of no
    // other host. CVL-721: a full url on the site's host or its twin is asked
    // as given, then of the other one.
    const siteUrl = await siteUrlOf(ctx);
    const urls = /^https?:\/\//i.test(path) ? fullUrls(siteUrl, path) : pathUrls(siteUrl, path);
    const url = urls[0]!;
    let page;
    try {
      page = await firstStored(urls, (u) => crawlPageContent(env, { workspaceId: ctx.workspaceId, runId: latest.runId, url: u }));
    } catch (error) {
      // Backlog 68: a page the newest crawl did not reach is not a fault on our side.
      if (error instanceof SpiderError && error.status === 404) {
        throw new ToolFailure(
          `${pathOf(url)} is not in the newest crawl (run ${latest.runId}): the crawl did not reach it or it is past the page limit. `
            + 'cvl_site_pages lists what it holds; cvl_run_crawl crawls again.',
          { code: 'page_not_in_crawl', run_id: latest.runId, url },
        );
      }
      throw error;
    }
    const { issues: rows, fixes } = compactIssues(page.issues, page.facts);
    // CVL-463 #15: what Site audit counts for this page, and what it leaves out with the reason (never dropped).
    const decided = await pageDecisions(ctx, latest.runId, page.url, rows.map((r) => r.id));
    const { issues, notInAudit } = auditSplit(rows, siteUrl, decided);
    const wholePage = typeof page.facts?.wordCount === 'number' ? page.facts.wordCount : null;
    return {
      // Same class as the page list, and for the same reason: this is the
      // crawl's reading of the page, not the site's visitors.
      evidence: 'indexed' as const,
      run_id: latest.runId,
      // CVL-446 #24: how old the crawl this page comes from is.
      crawl_age: crawlAge(latest),
      url: page.url,
      path: pathOf(page.url),
      status: page.statusCode,
      // Backlog 68: whether a browser drew the page the crawl audited (null: not recorded).
      rendered: renderedOf(page.facts),
      // CVL-461 S27: why the crawler did or did not load it in a browser, in the room's words (null: not recorded).
      // Absent when the crawl recorded none; a code this build does not know is given as sent, as in the XLSX.
      ...(renderedBecause(page.facts?.renderReason) === undefined ? {} : { rendered_because: renderedBecause(page.facts?.renderReason) }),
      title: page.title,
      description: page.description,
      h1: page.h1,
      lang: page.lang,
      canonical: page.canonical,
      headings: page.headings.map((h) => h.text),
      text: page.text,
      // Backlog 57: `words` is the crawl's whole-page count, the figure cvl_site_pages lists;
      // `main_text_words` counts only the main text below, with the site chrome removed.
      words: wholePage ?? page.wordCount,
      main_text_words: page.wordCount,
      truncated: page.truncated,
      issues,
      not_in_audit: notInAudit,
      ...(args.fixes === true || args.fixes === 'true' ? { fix_catalog: fixes } : {}),
      ...(page.notMeasured ? { limit: page.notMeasured } : {}),
      // PT18: the page's type, as the store has it.
      page_type: (await pageTypeLookup(ctx))(page.url),
    };
  },
};
