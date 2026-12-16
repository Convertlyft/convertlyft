/**
 * CVL-446 #3: Search Console's searches and pages through MCP and REST — the rows behind the SEO Overview's totals,
 * the same 28 captured days. APPENDED, NEVER SHUFFLED (route-lock.json).
 */
import type { ToolSpec } from './spec';
import { arr, int, num, obj, oneOf, result, str, t, type ToolOutputSchema } from './output-schema-kit';

export const SEO_SEARCH_CONSOLE_SPEC: ToolSpec = {
  name: 'cvl_seo_search_console', title: 'Searches and pages from Google Search Console',
  description:
    'Which Google searches showed this site and which pages got them, from the stored Search Console capture (web search), for the 28 days ending on the newest day both the page and the search captures hold and finished writing (cvl_seo_overview ends on the page capture alone, so its window can end a day or two later). ' +
    'by: query (default) gives one row per search: clicks, impressions, ctr (clicks / impressions) and position (average, weighted by impressions); page narrows the rows and the totals to one page (its address as by: page lists it; a query string is ignored). ' +
    'by: page gives one row per page (its address without the query string) with the same figures, including the impressions Google does not name a search for. ' +
    'totals.unnamed_impressions: the impressions Google keeps anonymous (page totals minus the named searches, never below 0), so a short search list is not a short story; null, with a reason, until the search capture has run. properties: how many Search Console properties the totals sum (normally 1). ' +
    'Most clicks first; limit (default 50, at most 200) and cursor page the rows. window is null with a reason when nothing is captured yet. Measured by Google, in Google’s Pacific-time days. Reads only; buys nothing. ' +
    'provisional: the days after window.to that Search Console already shows, not final yet (from, to, days, clicks, impressions; the page filter applies), summed apart and never in totals or rows; null without any.',
  inputSchema: {
    type: 'object',
    properties: {
      by: { type: 'string', enum: ['query', 'page'], description: 'query (default): one row per search. page: one row per page.' },
      page: { type: 'string', description: 'by: query only — the searches for this one page, its address as by: page lists it (a query string is ignored).' },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
      cursor: { type: 'string', description: 'next_cursor from the previous answer.' },
    },
  },
  class: 'read', surfaces: ['mcp', 'rest'], scopes: ['reports:read'],
};

const figures = { clicks: int, impressions: int, ctr: num, position: num };

export const SEO_SEARCH_CONSOLE_OUTPUT_SCHEMAS: Record<string, ToolOutputSchema> = {
  cvl_seo_search_console: result({
    evidence: str,
    by: oneOf('query', 'page'),
    window: { ...obj({ from: str, to: str, days: int, time_zone: str }, ['from', 'to', 'days', 'time_zone']), ...t('object', 'null') },
    reason: str,
    totals: { ...obj({ clicks: int, impressions: int, named_impressions: t('integer', 'null'), unnamed_impressions: t('integer', 'null') }, ['clicks', 'impressions', 'named_impressions', 'unnamed_impressions']), ...t('object', 'null') },
    properties: int,
    provisional: { ...obj({ from: str, to: str, days: int, clicks: int, impressions: int }, ['from', 'to', 'days', 'clicks', 'impressions']), ...t('object', 'null') },
    rows: arr(obj({ query: str, page: str, ...figures }, ['clicks', 'impressions', 'ctr', 'position'])),
    rows_total: int, truncated: { type: 'boolean' }, next_cursor: t('string', 'null'),
  }, ['evidence', 'by', 'window', 'rows', 'rows_total', 'truncated', 'next_cursor']),
};
