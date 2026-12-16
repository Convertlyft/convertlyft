/**
 * CVL-388 S25 (grill Q27): the SEO Overview through MCP, the same read the room shows (apps/web/seo-overview.mjs) and
 * the same one sentence (owner-words.ts seoOverviewAnswer). APPENDED, NEVER SHUFFLED (route-lock.json).
 */
import type { ToolSpec } from './spec';
import { anyObj, arr, bool, int, obj, oneOf, result, str, t, type ToolOutputSchema } from './output-schema-kit';
import { SEARCH_CONSOLE_AGE } from './seo-output-schemas';

export const SEO_OVERVIEW_SPEC: ToolSpec = {
  name: 'cvl_seo_overview', title: 'How search is doing, in one answer',
  description:
    'How Google search is doing for this site, as the SEO room’s Overview shows it: one answer sentence, then Google’s visits (clicks) and times shown (impressions) for the last 28 captured days against the 28 before, ' +
    'the visits that landed from organic search and how many of them became results (with the denominator, from our own tag), and the pages getting more and less from Google (top 3 each by change in clicks; by times shown when a site has fewer than 10 clicks). ' +
    'moves: the next 3 moves, one per page (kind snippet | push | recover | indexed), each with lever, facts, action and ranked_by — ranked by Google views × how often the page converts (measured; no modelled click gain). A recover move (“Refresh this page”, cvl_seo_make_brief with its page_url) is a page Google showed 30%+ less whose place fell 3 or more (or is not known); it carries prev_position and lost_searches, the searches that lost the page the most views (null when Search Console gave none). ' +
    'notes: pages Google showed 30%+ less while their place held within 2 — fewer people searched; never a move, nothing to do. same_as_last_year names the month when the same days a year before dipped too (only with 13+ months stored). ' +
    'search is null when Search Console has nothing to read yet; search_console says why (not_connected, waiting, no_property, reconnect). from_search.tracked is false when the site has recorded no result at all in 56 days; next then says what to check (cvl_event_meanings; cvl_kpi when the only results in the window came with no visit to tie them to), worded by whether anything is set to count as a result and whether a visitor outside the team ever reached it. Reads only; buys nothing. ' +
    'since_last_scan (when present): the newest crawl against the one before, the room’s “Since last scan” card — problems the site fixed and on how many pages, new ones, and our own check updates counted apart (never as fixed or new); varies_between_crawls names problems that came and went within the last 5 compared crawls, held_pages their pages — counted as neither. ' +
    'provisional: the days after search.to that Search Console already shows (from, to, days, clicks, impressions), not final yet and summed apart: never in search, up, down or moves; null without any.',
  inputSchema: { type: 'object', properties: {} },
  class: 'read', surfaces: ['mcp', 'rest'], scopes: ['reports:read'],
};

const mover = obj({ page: str, now: int, before: int, change: int }, ['page', 'now', 'before', 'change']);

export const SEO_OVERVIEW_OUTPUT_SCHEMAS: Record<string, ToolOutputSchema> = {
  cvl_seo_overview: result({
    answer: str, site_type: t('string', 'null'),
    search_console: oneOf('connected', 'waiting', 'no_property', 'reconnect', 'not_connected'),
    window: obj({ from: str, to: str, days: int, basis: oneOf('search_console', 'last_28_days') }, ['from', 'to', 'days', 'basis']),
    search: t('object', 'null'),
    search_console_age: SEARCH_CONSOLE_AGE,
    provisional: { ...t('object', 'null'), description: 'Search Console days after search.to, not final yet (from, to, days, clicks, impressions); null without any.' },
    from_search: obj({ visits: int, results: int, prev_visits: int, prev_results: int, tracked: bool, result_word: str }, ['visits', 'results', 'tracked']),
    pages: t('object', 'null'),
    up: arr(mover), down: arr(mover), moves: arr(anyObj), evidence: str,
    notes: arr(obj({ kind: str, page: str, query: t('string', 'null'), views: int, before: int, position: t('number'), same_as_last_year: t('string', 'null'), note: str }, ['kind', 'page', 'views', 'before', 'position', 'note'])),
    since_last_scan: obj({ fixed: int, fixed_pages: int, new: int, new_pages: int, checker_updated: int, unverified: int, crawl_started_at: t('string', 'null'), compared_with: t('string', 'null'),
      varies_between_crawls: arr(str), held_pages: int },
      ['fixed', 'fixed_pages', 'new', 'new_pages']),
    // CVL-463 (#25): present only when from_search.tracked is false: what to check, worded by what the mapping shows.
    next: arr(obj({ tool: str, args_prefilled: anyObj, why: str }, ['tool', 'why'])),
  }, ['answer', 'search_console', 'window', 'from_search']),
};
