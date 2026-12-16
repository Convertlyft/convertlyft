/**
 * CVL-446 #3: cvl_seo_search_console — the stored Search Console capture's searches (seo_gsc_query_day) and pages
 * (gsc_page_day, web), over 28 days ending on the newest day BOTH captures hold. The page and search captures run
 * separately (packages/operator/src/gsc-capture.ts), so ending on the page capture alone would count days with no
 * searches yet as searches Google left unnamed. CVL-463 (#33): each capture's newest day is also capped at what it
 * marked covered (gsc_capture_coverage, 'web' and 'query'): it writes a window's rows a page at a time and marks the
 * window after the last page, so a day can hold rows before it holds all of them. Page totals include the searches
 * Google does not name; the gap between the two is said, not hidden. Like the SEO Overview (apps/web/seo-overview.mjs),
 * it sums every Search Console property the site holds rows for, and says how many (with page, those holding that page).
 */
import { spec, ToolFailure, type McpTool } from '../registry';
import { slice } from './paging';

const WINDOW_DAYS = 28;
type Row = { key: string; clicks: number; impressions: number; weighted: number };

const shape = (r: Row) => ({
  clicks: r.clicks,
  impressions: r.impressions,
  ctr: r.impressions ? Math.round((r.clicks / r.impressions) * 10_000) / 10_000 : 0,
  position: r.impressions ? Math.round((r.weighted / r.impressions) * 100) / 100 : 0,
});
const byWorth = (a: Row, b: Row) => b.clicks - a.clicks || b.impressions - a.impressions || a.key.localeCompare(b.key);
const num = (r: Row): Row => ({ ...r, clicks: Number(r.clicks), impressions: Number(r.impressions), weighted: Number(r.weighted) });

export const seoSearchConsole: McpTool = {
  ...spec('cvl_seo_search_console'),
  async run(ctx, raw) {
    const args = raw ?? {};
    const by = args.by ?? 'query';
    if (by !== 'query' && by !== 'page') throw new ToolFailure('by is query or page.', { code: 'invalid_argument', field: 'by' });
    // A page is named as `by: page` lists it: its address without the query string.
    const page = typeof args.page === 'string' && args.page ? args.page.split('?')[0]! : null;
    if (page && by === 'page') throw new ToolFailure('page filters by: query only.', { code: 'invalid_argument', field: 'page' });

    // A capture with no coverage row ends on its rows, as before coverage was read.
    const newest = (rows: string, type: string) =>
      `(select least(max(day), coalesce((select max(covered_through) from gsc_capture_coverage where workspace_id = $1 and search_type = '${type}'), max(day)))::text
          from ${rows})`;
    const [last] = await ctx.db.query<{ pages: string | null; searches: string | null }>(
      `select ${newest(`gsc_page_day where workspace_id = $1 and search_type = 'web'`, 'web')} as pages,
              ${newest('seo_gsc_query_day where workspace_id = $1', 'query')} as searches`, [ctx.workspaceId]);
    const pagesTo = last?.pages ?? null;
    const empty = { evidence: 'measured', by, window: null, totals: null, properties: 0, rows: [], rows_total: 0, truncated: false, next_cursor: null };
    if (!pagesTo) {
      return { ...empty, reason: 'Search Console has nothing captured for this site yet: it is not connected, or its first capture has not run. cvl_seo_overview says which.' };
    }
    const searchesTo = last?.searches ?? null;
    if (!searchesTo && by === 'query') {
      return { ...empty, reason: 'Search Console pages are captured but its searches are not yet: the search capture runs on its own and has not finished its first run. by: page answers now.' };
    }
    const to = searchesTo && searchesTo < pagesTo ? searchesTo : pagesTo;
    const inWindow = `workspace_id = $1 and day > $2::date - ${WINDOW_DAYS} and day <= $2::date`;
    const onPage = page ? ` and split_part(page, '?', 1) = $3` : '';
    const params = page ? [ctx.workspaceId, to, page] : [ctx.workspaceId, to];
    const sums = 'sum(clicks)::int as clicks, sum(impressions)::int as impressions, sum(position * impressions)::float8 as weighted';
    const [pages, queries, [props], [fresh]] = await Promise.all([
      ctx.db.query<Row>(`select split_part(page, '?', 1) as key, ${sums} from gsc_page_day where ${inWindow} and search_type = 'web'${onPage} group by 1`, params),
      searchesTo ? ctx.db.query<Row>(`select query as key, ${sums} from seo_gsc_query_day where ${inWindow}${onPage} group by 1`, params) : Promise.resolve([] as Row[]),
      ctx.db.query<{ n: number }>(`select count(distinct site_url)::int as n from gsc_page_day where ${inWindow} and search_type = 'web'${onPage}`, params),
      // CVL-969: the newer days Search Console already shows (0597, web), not final yet: summed apart, never in the window.
      ctx.db.query<{ from: string | null; to: string; days: number; clicks: number; impressions: number }>(
        `select min(day)::text as "from", max(day)::text as "to", count(distinct day)::int as days, coalesce(sum(clicks), 0)::int as clicks,
                coalesce(sum(impressions), 0)::int as impressions from gsc_page_day_fresh where workspace_id = $1 and day > $2::date${onPage}`, params),
    ]);
    const total = (rows: Row[], k: 'clicks' | 'impressions') => rows.reduce((s, r) => s + Number(r[k]), 0);
    const impressions = total(pages, 'impressions');
    const named = searchesTo ? total(queries, 'impressions') : null;
    const all = (by === 'query' ? queries : pages).map(num).sort(byWorth);
    const s = slice(all, args, 50, 200);
    return {
      evidence: 'measured',
      by,
      window: { from: new Date(Date.parse(`${to}T00:00:00Z`) - (WINDOW_DAYS - 1) * 86_400_000).toISOString().slice(0, 10), to, days: WINDOW_DAYS, time_zone: 'America/Los_Angeles' },
      // Totals are for the page asked for, when one is.
      totals: {
        clicks: total(pages, 'clicks'), impressions, named_impressions: named,
        // Google names fewer impressions than it counts; rounding on its side can leave a few the other way, never below 0.
        unnamed_impressions: named === null ? null : Math.max(0, impressions - named),
      },
      properties: Number(props?.n ?? 0),
      provisional: fresh?.from ? { ...fresh, days: Number(fresh.days), clicks: Number(fresh.clicks), impressions: Number(fresh.impressions) } : null,
      ...(searchesTo ? {} : { reason: 'Search Console searches are not captured yet, so named_impressions and unnamed_impressions are null.' }),
      rows: s.rows.map((r) => ({ [by]: r.key, ...shape(r) })),
      rows_total: s.total,
      truncated: s.truncated,
      next_cursor: s.next_cursor,
    };
  },
};
