import type { ToolSpec, ToolInputSchema } from './spec';
import { SPEND_INPUTS } from './research-tool-specs';

/**
 * SEO ROOM REBUILD (PRD 2026-10-07) — the room's reads and free writes, one
 * spec each, served on MCP and REST (`/api/seo/*`) from the same handlers the
 * room uses (apps/web/seo-room-*.mjs). Appended to the server half, never
 * shuffled.
 *
 * Reads take `reports:read`. Free writes take the opt-in `seo:write` and run
 * immediately with it (`executesWithScope`); without it the call is refused
 * on scope (`missing_scope`) before any draft. The two PAID steps (run the
 * chain, generate a brief) run directly under `seo:write` too since Agent
 * Surface S11 (D26, Q9): "a capped write" — no proposal step; the chain's own
 * gate keeps every purchase inside this site's daily limit and 0245's platform
 * ceiling.
 */
/**
 * Backlog #90 — the chain's worst case, in credits: every purchase it can make
 * by its gate's own reserve (seo-flow-provider.mjs RESERVE_USD, seo-flow-briefs.mjs
 * AI_RESERVE_USD) times its step limits (seo-flow-chain.mjs AUTO_BRIEFS,
 * EXPANSION_SEEDS; seo-flow-competitors.mjs AUTO_INCLUDE), at 0245's 3,000
 * credits a dollar. 510-mcpbl-access pins all three to that code. CVL-788 (iv): a brief's results page is two
 * reserves now (serpTask, then serpAfterTask only when the task fails), which together hold what serp did.
 * CVL-813: serpTask is split with serpDeep (page two, when page one leaves too few pages to read): together its 0.002.
 */
export const SEO_CHAIN_MAX_CREDITS = { perBrief: 330, perMarket: 3300, perPinnedCompetitor: 150 } as const;

const market = { type: 'integer', minimum: 1, description: 'Market as a location code (e.g. 2784 for the United Arab Emirates; location_code is accepted too). Omit for the primary market.' } as const;
/** Older argument names the room reads still accept (backlog 108), declared so the unknown-argument check (105) lets them through. */
const location_code = { type: 'integer', minimum: 1, description: 'Older name for market, still accepted.' } as const;
const pageUrl = { type: 'string', description: 'Older name for page_url, still accepted.' } as const;
const cursor = { type: 'string', description: 'The next_cursor value from the previous page.' } as const;
const limit = { type: 'integer', minimum: 1, maximum: 50, description: 'Rows per page, at most 50 (the default).' } as const;
const keyword = { type: 'string', description: 'The search, as typed.' } as const;
/** CVL-446 #7b: a free write's preview: nothing is written; the answer names the plan allowance it would use. */
const PREVIEW = { type: 'boolean', description: 'true: change nothing; answer the plan allowance this would use and whether it fits.' } as const;
const keywords = { type: 'array', items: { type: 'string', maxLength: 120 }, maxItems: 200, description: 'One or more searches, at most 200, each at most 120 characters.' } as const;
const obj = (properties: Record<string, unknown>, required: string[] = []): ToolInputSchema =>
  ({ type: 'object', properties, ...(required.length ? { required } : {}) }) as ToolInputSchema;

const read = (name: string, title: string, description: string, mirrors: string, inputSchema: ToolInputSchema): ToolSpec => ({
  name, title, description, inputSchema, class: 'read', surfaces: ['mcp', 'rest'], scopes: ['reports:read'], mirrors, untrustedContent: true,
});
const write = (name: string, title: string, description: string, mirrors: string, inputSchema: ToolInputSchema): ToolSpec => ({
  name, title, description, inputSchema, class: 'write', surfaces: ['mcp', 'rest'], scopes: ['seo:write'], mirrors, executesWithScope: 'seo:write',
});

export const SEO_ROOM_TOOL_SPECS: readonly ToolSpec[] = [
  read('cvl_seo_flow', 'SEO chain status',
    'Where the automatic SEO chain stands for this site: crawl, keywords, competitors, SEO to-dos (the opportunities step) and briefs, each done / running / waiting for the daily limit / failed with its reason, plus counts, and a search_console step (done, waiting, or not-connected). briefs is running while any brief is still being made. run_id is the crawl run the chain worked from — the run_id cvl_site_pages and cvl_page_content name. Read from stored rows.',
    '/api/seo/flow', obj({})),
  read('cvl_seo_keyword', 'One keyword in detail',
    'One search in detail: volume, difficulty, intent, your tracked position and its 90-day history beside your rivals on the same dates, the page mapped to it, the stored top 10, and related searches and questions. Stored rows only. A search not in this site’s keyword list answers on_file: false with suggested_next cvl_seo_keyword_metrics, instead of empty fields.',
    '/api/seo/keyword', obj({ keyword, market, location_code }, ['keyword'])),
  read('cvl_seo_opportunities', 'SEO to-dos',
    'The ranked to-do list: searches your competitors win and you do not, related searches around your money keywords, and Search Console near-misses (position 8–30, ≥10 impressions in 28 days) — each mapped to a page (page_url, null for a new page) with one action (improve / create / track), the reason, the evidence date and its brief. priority is the stored score; dots is that score as 1–5 relative to the top row on this page, for display only. briefStatus is the brief for that search: null (none), queued, crawling, ready or failed; briefOpened says whether someone has opened it.',
    '/api/seo/opportunities', obj({ market, location_code, action: { type: 'string', enum: ['improve', 'create', 'track'] }, limit, cursor })),
  // CVL-446 B2: the one READ that marks what it read (readMarks; the writer guard in allowlist.test.ts names it).
  { ...read('cvl_seo_brief', 'Competitor page brief',
    'The stored brief for one search: the top pages studied and how each crawl went, what most of them do that your page does not (only items at least 3 pages and 60% agree on), the keyword groups and the suggested title, meta, outline, questions and structured data. For your page: why (Google views and clicks, and how often its visits become results, with the denominator) and its top non-brand searches (keep: already top 3). benchmark: what the top pages read do (words median and range, an estimate). Never generated by reading it. Reading a Ready brief marks it opened (the first read only), as opening it in the SEO room does, so it leaves the room’s count of briefs not yet opened; that mark is the only thing a read changes.',
    '/api/seo/brief', obj({ keyword, market, location_code }, ['keyword'])),
    // seo_briefs.opened_at: set on the first read of a Ready brief of this workspace, never changed after (the room's open-brief).
    readMarks: ['opened_at'] },
  read('cvl_seo_agency_matrix', 'Competitors across your sites',
    'Each competitor against this workspace in one market, with its score. A token covers its own workspace only (scope: workspace); the cross-site comparison of every workspace you belong to is in the signed-in SEO room.',
    '/api/seo/agency-matrix', obj({ market, location_code })),
  write('cvl_seo_track_keywords', 'Track searches',
    'Add searches to Rankings in a market. Checks follow the market\'s existing schedule; plan limits apply. Idempotent. dry_run: true tracks nothing and answers the tracked-keywords allowance it would use (before, after, fits) and why it would be refused, if it would.',
    '/api/seo/track-keywords', obj({ keywords, market, location_code, dry_run: PREVIEW,
      // CVL-482 2.1 (owner Q12): swap at the limit — stop tracking these in the same write.
      swapOut: { type: 'array', items: { type: 'string', maxLength: 120 }, maxItems: 10, description: 'Searches to stop tracking in the same write, to make room at the plan’s limit (cvl_seo_brief after.track.weakest offers them). Never more than the owner chose. Only at the limit: when the searches fit without it, nothing is changed and it is refused (409 swap_not_needed).' } }, ['keywords'])),
  write('cvl_seo_untrack_keywords', 'Stop tracking searches',
    'Remove searches from Rankings in a market. Idempotent.',
    '/api/seo/untrack-keywords', obj({ keywords, market, location_code }, ['keywords'])),
  write('cvl_seo_set_competitor_state', 'Pin or hide a competitor',
    'Pin a competitor (always used), hide one (state hidden, or its older name dismissed: hidden 180 days), or clear the choice. An authority site cannot be pinned. Idempotent. dry_run: true changes nothing and answers the competitors allowance a pin would use (before, after, fits) and why it would be refused, if it would.',
    '/api/seo/set-competitor-state', obj({ domain: { type: 'string' }, state: { type: 'string', enum: ['pinned', 'dismissed', 'none', 'hidden'] }, market, location_code, dry_run: PREVIEW }, ['domain', 'state'])),
  write('cvl_seo_brief_keywords', 'Add or skip keywords in an SEO content brief',
    'Decide the searches listed under a stored SEO content brief’s "Keywords to add" — add, skip, or clear, several at once (the room’s "Add all"). Name the brief by its own search. Idempotent.',
    '/api/seo/brief-keywords', obj({ search: { type: 'string', description: 'The brief’s own search, as cvl_seo_brief names it.' }, keywords, decision: { type: 'string', enum: ['add', 'skip', 'none'] }, market, location_code }, ['search', 'keywords', 'decision'])),
  write('cvl_seo_opportunity_track', 'Track an SEO to-do',
    'Act on an SEO to-do from cvl_seo_opportunities by tracking its search. Idempotent.',
    '/api/seo/opportunity-track', obj({ keyword, market, location_code }, ['keyword'])),
  write('cvl_seo_set_keyword_money', 'Money keyword or not',
    'Mark a search as a money keyword (counts for competitors and SEO to-dos) or not. The same call with the other value undoes it.',
    '/api/seo/set-keyword-money', obj({ keyword, money: { type: 'boolean' }, market, location_code }, ['keyword', 'money'])),
  write('cvl_seo_map_keyword_page', 'Map a search to a page',
    'Say which page of the site targets a search. Answers the page it had before.',
    '/api/seo/map-keyword-page', obj({ keyword, page_url: { type: 'string', description: 'Full address of the page. (pageUrl is accepted too.)' }, pageUrl, market, location_code }, ['keyword', 'page_url'])),
  write('cvl_seo_add_keywords', 'Add searches',
    'Add searches to the keyword list, optionally for one page. Idempotent.',
    '/api/seo/add-keywords', obj({ keywords, page_url: { type: 'string', description: 'Full address of the page. (pageUrl is accepted too.)' }, pageUrl, market, location_code }, ['keywords'])),
  {
    name: 'cvl_seo_run_flow', title: 'Run the SEO chain',
    description: 'Run the SEO chain again from the newest crawl (or from one step): keywords, competitors, SEO to-dos and SEO content briefs. Search data is included in the plan, inside this site’s daily limit, with no per-call confirmation; each new brief uses one of the month’s SEO content briefs. It starts at once; cvl_seo_flow follows it. A step that meets the limit waits for tomorrow. cvl_usage shows what was used. dry_run: true gives, without buying, how much of today’s limit is used (rounded) and whether it fits (fits_today); nothing is charged per call.',
    inputSchema: obj({ from_step: { type: 'string', enum: ['crawl', 'enrich', 'competitors', 'opportunities', 'briefs'], description: 'Start from this step. (fromStep is accepted too.)' }, fromStep: { type: 'string', enum: ['crawl', 'enrich', 'competitors', 'opportunities', 'briefs'], description: 'Older name for from_step, still accepted.' }, ...SPEND_INPUTS }),
    class: 'write', surfaces: ['mcp', 'rest'], scopes: ['seo:write'], executesWithScope: 'seo:write', keepFields: ['runId'],
  },
  {
    name: 'cvl_seo_make_brief', title: 'Generate a competitor page brief',
    description: 'Make the SEO content brief for one search: it reads the live top results, crawls the top pages and writes suggestions. It uses one of the month’s SEO content briefs (refilled on the 1st), inside this site’s daily limit, with no per-call confirmation. A brief made in the last 7 days is returned as it is unless force is true. cvl_seo_brief reads it. dry_run: true gives, without making it, how much of today’s limit is used (rounded) and whether it fits (fits_today); nothing is charged per call. ' +
      'page_url (the Overview’s “Refresh this page” move): the brief is locked to that page of this site and every rebuild keeps it; with no keyword it plans for the page’s own title as the last crawl read it. Give keyword, page_url or both; the answer’s keyword is the search the brief is for. A search whose brief is already locked to another page is refused.',
    inputSchema: obj({ keyword, page_url: { type: 'string', description: 'A page on this site’s own domain (full address) to lock the brief to: the page a “Refresh this page” move names.' }, market, location_code, force: { type: 'boolean', description: 'Make it again even when a brief from the last 7 days exists. Within 30 days it reuses the results and pages already read; only unread pages are crawled again.' }, fresh: { type: 'boolean', description: 'With force: forget the stored evidence, buy the results and read every page again.' }, ...SPEND_INPUTS }),
    class: 'write', surfaces: ['mcp', 'rest'], scopes: ['seo:write'], executesWithScope: 'seo:write', keepFields: ['briefId'],
  },
  // App touch-ups #8 (2026-10-11): a market beside the others, alongside cvl_seo_track_keywords.
  write('cvl_seo_add_market', 'Add a market',
    'Start tracking this site in another market (country, language and device). The new market copies the primary market’s tracked searches and is checked weekly (Mondays, 02:00 UTC); its checks are included in the plan and count toward keywords tracked; the primary market does not change. Nothing is bought when it is added. dry_run: true answers what would be added and when the first check runs, without adding anything. A market already tracked is refused.',
    '/api/seo/add-market', obj({
      location_code: { type: 'integer', minimum: 1, description: 'The country as a location code (e.g. 2840 for the United States).' },
      language_code: { type: 'string', pattern: '^[a-z]{2,3}$', description: 'The search language, e.g. en.' },
      device: { type: 'string', enum: ['desktop', 'mobile'] },
      dry_run: { type: 'boolean', description: 'Answer what would be added and the first check date; add nothing.' },
    }, ['location_code', 'language_code', 'device'])),
];

/**
 * CVL-388 S2 (owner: "Check now is free"): the room's Check now for a connected app. Appended at the
 * END of SERVER_TOOL_SPECS (tools/list order is published; route-lock.json).
 */
export const SEO_CHECK_NOW_SPEC: ToolSpec = {
  name: 'cvl_seo_check_now', title: 'Check where tracked searches rank now',
  description: 'Check where this site ranks in the top 10 right now for one tracked search (keyword), or for every search a market tracks. Free, once a day per search: a search already checked today is not checked again and the answer says so. It starts at once and does not wait; the positions land on cvl_seo_rank within minutes. Only searches the market tracks can be checked (cvl_seo_track_keywords adds one). Omit market for the primary market.',
  inputSchema: obj({ keyword: { type: 'string', description: 'One tracked search, as typed. Omit to check every search the market tracks.' }, market, location_code, device: { type: 'string', enum: ['desktop', 'mobile'], description: 'The device the market is tracked on. Omit for the market\'s own.' } }),
  class: 'write', surfaces: ['mcp', 'rest'], scopes: ['seo:write'], executesWithScope: 'seo:write',
};

/** CVL-388 S3 (Appendix B): the Site audit's "Not a problem", the same row cvl_seo_issue_on_purpose
 *  writes. Appended at the END of SERVER_TOOL_SPECS (tools/list order is published). */
export const SEO_NOT_A_PROBLEM_SPEC: ToolSpec = {
  name: 'cvl_seo_issue_not_a_problem', title: 'Mark a Site audit issue Not a problem',
  description: 'Say a Site audit issue is not a problem on this site (a redirect you put there, a page kept out of Google on purpose): it stops counting and is listed under Not a problem. With page, on that one page only: the issue still counts on its other pages, so a deliberate noindex on /demo never hides an accidental one on the homepage. not_a_problem: false counts it again. A preview unless dry_run: false: show the owner, apply on their yes. Idempotent.',
  inputSchema: obj({ issue: { type: 'string', description: 'The issue id, as cvl_seo_audit lists it.' }, page: { type: 'string', maxLength: 2048, description: 'One affected page\'s full address, as cvl_seo_audit lists it: mark the issue not a problem on that page only. Omit for the whole site.' }, not_a_problem: { type: 'boolean', description: 'false counts it again (the default is true).' }, dry_run: { type: 'boolean', description: 'A preview unless false (the default is true): nothing changes until the owner says yes.' } }, ['issue']),
  class: 'write', surfaces: ['mcp', 'rest'], scopes: ['seo:write'], executesWithScope: 'seo:write',
};

/**
 * CVL-482 2.1 (rework of #1268 on #1461): "I've published" on a content brief. Appended at the END of
 * SERVER_TOOL_SPECS (tools/list order is published; route-lock.json).
 */
export const SEO_BRIEF_PUBLISHED_SPEC: ToolSpec = {
  name: 'cvl_seo_brief_published', title: 'Say a brief’s page is live',
  description: 'Say the page a content brief asked for is live, and where: the address on this site’s own domain (http(s), www folded; a subdomain, port, user name or password is refused; default: the brief’s page). It publishes the brief’s draft exactly as cvl_seo_draft_publish does (sending the brief to Drafts first when it has no draft yet; a brief that cannot become a draft is refused with its reason). The next crawl reads the page back: each checklist item it sees is ticked, and the brief is Confirmed live once the page has the draft’s title and H1. cvl_seo_brief then says whether it Worked: Google views (100+ in either window), average position (20+ views a side and a move of 3+ places) and clicks (10+ in both windows), the 28 days after Confirmed live against the 28 before, before and after, never a cause. Saying it again with a new address starts the read-back over. Free; nothing is bought.',
  inputSchema: obj({ search: { type: 'string', maxLength: 120, description: 'The brief’s own search, as cvl_seo_brief names it.' }, keyword, url: { type: 'string', maxLength: 2048, description: 'The full address where it went live, on this site. Omit for the brief’s page.' }, market, location_code }, ['search']),
  // REST POST /api/tools/cvl_seo_brief_published (no route of its own, as cvl_seo_check_now).
  class: 'write', surfaces: ['mcp', 'rest'], scopes: ['seo:write'], executesWithScope: 'seo:write',
};

/**
 * CVL-482 3.4 (owner Q10): Not for us, Later and Show again on a content brief idea (room action opportunity-act).
 * Appended at the END of SERVER_TOOL_SPECS (tools/list order is published; route-lock.json).
 */
export const SEO_OPPORTUNITY_SET_SPEC: ToolSpec = {
  name: 'cvl_seo_opportunity_set', title: 'Not for us, or Later, on a content brief idea',
  description: 'Set aside a content brief idea from cvl_seo_opportunities (an improve or create row). mark not_for_us: never suggested again — off the Content briefs list, never briefed by the chain, listed under Not for us. mark later: out of the list until `when` (tomorrow, week, month, or a day YYYY-MM-DD from tomorrow to a year ahead; UTC), and back early when its data changes (a newer crawl that reads its own page, or its position moving 3+ places or into another band: 1–3, 4–10, 11–50, 51–100, out of the top 100). mark show_again: undoes either. A row that is done or tracked is not changed. Free; idempotent.',
  inputSchema: obj({ keyword, mark: { type: 'string', enum: ['not_for_us', 'later', 'show_again'], description: 'not_for_us, later or show_again.' },
    when: { type: 'string', maxLength: 10, description: 'For later: day (the next day), week, month, or a date (YYYY-MM-DD). Default: day.' }, market, location_code }, ['keyword', 'mark']),
  // REST POST /api/tools/cvl_seo_opportunity_set (no route of its own, as cvl_seo_brief_published).
  class: 'write', surfaces: ['mcp', 'rest'], scopes: ['seo:write'], executesWithScope: 'seo:write',
};

export const SITEMAP_TOOL_SPECS: readonly ToolSpec[] = [
  // Owner decisions Q48/Q49 (2026-10-14): Search Console sitemaps. Google's own
  // stages only — never "indexed"; requesting indexing for a page stays a
  // manual step in Search Console (inspect_url), by Google's design.
  read('cvl_seo_sitemaps', 'Sitemaps in Search Console',
    'This site’s sitemaps as Google Search Console reports them, each at one of Google’s stages: submitted (lastSubmitted), read (Google downloaded it, lastDownloaded) or processed (with Google’s warning and error counts and how many pages it lists). None of these means the pages are on Google. write_access says whether the connection may submit a sitemap. inspection is the stored URL Inspection answer per page from the last crawl, each with inspect_url — the Search Console page where a person presses Request indexing themselves (Google offers no API for that). path reads one sitemap: the re-check after cvl_seo_submit_sitemap. source is stored when Google could not be reached and this is what Google last reported.',
    '/api/seo/sitemaps', obj({ path: { type: 'string', maxLength: 2048, description: 'One sitemap’s full address, to re-check just that one.' } })),
  write('cvl_seo_submit_sitemap', 'Submit a sitemap to Google',
    'Submit one sitemap to Google Search Console for this site. A preview by default: without confirm: true it answers what would be sent and whether the connection may send it, and sends nothing — show that to the owner and submit only once they agree. With confirm: true it submits, answers the sitemap’s state and a next hint to re-check it later with cvl_seo_sitemaps; Google reads a submitted sitemap on its own schedule. Submitting does not put pages on Google by itself. feedpath defaults to /sitemap.xml at the site. needs_write_access means the connection was granted read-only access: the owner grants it once from the Indexing tab in the SEO room.',
    '/api/seo/submit-sitemap', obj({
      feedpath: { type: 'string', maxLength: 2048, description: 'The sitemap’s full address on this site, e.g. https://example.com/sitemap.xml. Defaults to /sitemap.xml.' },
      confirm: { type: 'boolean', description: 'true submits. Leave it out for the preview, which sends nothing.' },
    })),
];
