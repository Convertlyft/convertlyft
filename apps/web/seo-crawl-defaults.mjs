// QA-096 (2026-10-19): the crawl schedule a site has before its owner saves one. SEO › Settings shows it
// and the 5-minute sweep (seo-flow-cron.mjs dueCrawls) runs it, from this one constant, so the screen
// can never say "Weekly" while nothing is scheduled again.
// CVL-872 (owner Q-872cap = 1, 2026-11-11): every crawl reads up to 5,000 pages, so a site with no number of its own does.
export const CRAWL_DEFAULT = Object.freeze({ schedule: 'weekly', maxPages: 5_000 });

/** CVL-872: the page limits the crawl pickers offer (Settings, Site audit, the setup wizard). */
export const CRAWL_PAGE_STEPS = Object.freeze([20, 50, 100, 250, 500, 1_000, 2_500, 5_000]);

/** CVL-872 (S6, Q-872cap): a crawl over `over` pages is big. It stops at `maxSeconds` (8 hours, the crawler's
 *  maxSeconds), and at most SEO_BIG_CRAWLS_AT_ONCE of them (default `atOnce`) run at once, from every door. */
export const BIG_CRAWL = Object.freeze({ over: 500, maxSeconds: 28_800, atOnce: 3 });

/** The crawler's time limit for a crawl of `maxPages`: a big crawl's, else none (the request as it always was). */
export function crawlSeconds(maxPages) {
  return Number(maxPages) > BIG_CRAWL.over ? BIG_CRAWL.maxSeconds : null;
}

/**
 * CVL-872: THE LONGEST A STARTED CRAWL IS STILL TAKEN TO BE RUNNING. The crawler restarts a broken crawl until 6 hours
 * after its time limit (sp#295), and the restart runs the whole limit again: 6 h + 2 × 8 h = 22 h, plus 2 h for the
 * checks at its end. One crawl at a time (RUNNING_CRAWL_SQL here and in packages/db/src/spider-crawl.ts), the account's
 * counting crawls (seo-crawl-guard.mjs), the stuck-run sweep (seo-audit-poll.mjs) and the big crawls counted
 * (cvl_big_crawls_running, 0585) all use it; pinned by tests/seo-crawl-one-at-a-time.test.ts.
 */
export const CRAWL_RUNNING_HOURS = 6 + (2 * BIG_CRAWL.maxSeconds) / 3600 + 2;

/** How many big crawls may run at once: SEO_BIG_CRAWLS_AT_ONCE (a whole number from 1), else BIG_CRAWL.atOnce. */
export function bigCrawlsAtOnce(env) {
  const n = Number(env?.SEO_BIG_CRAWLS_AT_ONCE);
  return Number.isInteger(n) && n >= 1 ? n : BIG_CRAWL.atOnce;
}

/**
 * CVL-872 (Q-872-big3, A + a1, DRAFT until the owner rules): the one line a big crawl started by hand gets while the
 * cap is full. Every door says this sentence, from here. The schedule waits for a later sweep and says nothing; the
 * claim's free first crawl is never refused (a1).
 */
export function bigCrawlBusyReason(running) {
  return `${running.toLocaleString('en-US')} big crawls (over ${BIG_CRAWL.over} pages) are running right now, so this one cannot start yet. `
    + `Try again later, or crawl up to ${BIG_CRAWL.over} pages now.`;
}

/** The number of big crawls running on the crawler now, through 0585's count-only function. */
export const BIG_CRAWLS_RUNNING_SQL = 'select public.cvl_big_crawls_running() as running';

/**
 * A big-crawl count that could not be read is 0: it never holds a crawl back. 42883 (no such function: 0585 is not in
 * yet, and it goes in before the code) passes quietly. Any other failure, above all a pool whose role may not run it
 * (42501), is logged with its code and nothing else (a message can carry an address), so a cap that stopped counting shows.
 */
export function bigCrawlsUnread(error) {
  if (error?.code !== '42883') console.warn(`[seo-crawl] big-crawl count unread (${String(error?.code ?? 'no code')}): it held nothing back`);
  return 0;
}
