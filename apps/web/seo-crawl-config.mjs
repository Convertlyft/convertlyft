// CVL-461 S18 — THE SAME SCAN FROM EVERY DOOR. One builder for what a site crawl of a workspace is sent: its page
// cap, its Search Console seeds, its custom rules, its robots/rewrite rules and its saved login. The room's crawl
// button and the schedule (seo-actions-audit.mjs run-audit), the claim of a free scan (claim-scan) and the MCP
// tool cvl_run_crawl (apps/mcp-server/lib/tools/site.ts) all build through it, so a scan started from Claude or
// ChatGPT is the scan the button starts. The MCP door still refuses a saved-login site (the one documented
// difference: a login is a credential the MCP door never handles).
//
// Behind the runtime flag seo_one_crawl_config (default OFF): off, each door keeps its own defaults (run-audit 50,
// the claim 50 with no seeds or rules, the MCP door 100 with none) and only run-audit builds here, as it always did.
// LEAN ON PURPOSE: the MCP tool and the chat import this on the dashboard's pool, so it imports nothing heavier than
// the readers it needs (seo-gsc-seeds.mjs, not seo-google-facts.mjs's cron graph).
import { readSiteAccessForCrawl, readSiteRulesForCrawl } from './seo-actions-site-access.mjs';
import { crawlRulesConfig } from './seo-custom-rules.mjs';
import { connectEnvironment, gscSeedsFor } from './seo-gsc-seeds.mjs';
import { CRAWL_DEFAULT } from './seo-crawl-defaults.mjs';

/** D8 (Agent Surface S6): a signed-in crawl's most pages — the same as the chat door's MAX_CRAWL_PAGES
 *  (packages/db/src/spider-crawl.ts) and the crawl API's CRAWL_API_CAPS. Failed pages do not spend it.
 *  CVL-872 (owner Q-872cap = 1, 2026-11-11): every crawl reads up to 5,000 pages, the first crawl's number. */
export const CRAWL_MAX_PAGES = 5000;
export const ONE_CRAWL_CONFIG_FLAG = 'seo_one_crawl_config';

/** The site's saved page cap (seo_site_context.crawl_max_pages, set in the room's crawl settings), or null. */
export async function savedCrawlCap(pool, ws) {
  try {
    const { rows } = await pool.query('select crawl_max_pages from seo_site_context where workspace_id = $1', [ws]);
    const n = Number(rows[0]?.crawl_max_pages);
    return Number.isInteger(n) && n >= 1 ? n : null;
  } catch {
    return null;
  }
}

/**
 * The pages a crawl reads: what the caller asked for when it asked; else, with the flag, the saved cap, then the
 * schedule's default (CRAWL_DEFAULT); else the door's own default. Always 1..CRAWL_MAX_PAGES.
 */
export async function crawlPages(pool, ws, { asked, doorDefault, oneConfig }) {
  // Off: the door's own expression, exactly as it was (run-audit's; the MCP door clamps again in startSiteCrawl).
  if (!oneConfig) return Math.min(Math.max(1, Number(asked) || doorDefault), CRAWL_MAX_PAGES);
  const n = Number(asked);
  const chosen = Number.isFinite(n) && n >= 1 ? n : (await savedCrawlCap(pool, ws)) ?? CRAWL_DEFAULT.maxPages;
  return Math.min(Math.max(1, Math.trunc(chosen)), CRAWL_MAX_PAGES);
}

/**
 * What else the crawl carries: the custom rules that still pass, the robots/rewrite rules and the login (the vault's,
 * for this run only), and the Search Console seeds (at most `maxPages`; a failed read costs the seeds, never the
 * crawl). `{ refused }` when a saved login cannot be sent: without it the crawler would audit the login page.
 */
export async function crawlExtras(pool, env, ws, crawlUrl, maxPages, { login = true, readRules = null } = {}) {
  // The custom rules' reader is handed in (seo-actions-custom.mjs readCustomRules) by the doors whose pool may read
  // the custom rules table; the dashboard role may not (0211), so the MCP door and the chat build without them, and
  // `customUnreadable` says so. A pool that refuses (42501) reads none rather than failing the crawl.
  let rules = [];
  let customUnreadable = !readRules;
  if (readRules) {
    try { rules = (await readRules(pool, ws)) ?? []; } catch (error) {
      if (error?.code !== '42501') throw error;
      customUnreadable = true;
    }
  }
  const custom = crawlRulesConfig(rules);
  // `login: false` (the MCP door): the robots/rewrite rules only, and the saved login is never read.
  const access = login ? await readSiteAccessForCrawl(pool, ws, crawlUrl) : await readSiteRulesForCrawl(pool, ws);
  if (access.state === 'refused') return { refused: access.reason };
  let gsc = { seeds: [], reason: null };
  try {
    gsc = await gscSeedsFor(pool, ws, connectEnvironment(env), crawlUrl, maxPages);
  } catch {
    gsc = { seeds: [], reason: 'unreadable' };
  }
  return { custom, customUnreadable, access, gsc, rules: { ...custom.config, ...access.config } };
}
