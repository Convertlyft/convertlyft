/**
 * CVL-388 S25 (grill Q27): cvl_seo_overview — the room's Overview read (apps/web/seo-overview.mjs) and its one
 * sentence (owner-words.ts seoOverviewAnswer), snake_cased. Measured from Search Console and our own tag.
 */
import { readOverview } from '../../../web/seo-overview.mjs';
import { RESULTS, purchaseWords, seoDemandNote, seoMoveLine, seoOverviewAnswer } from '../../../../packages/db/src/owner-words';
import { spec, type McpTool } from '../registry';
import { searchConsoleAge } from './gsc-age';
import { purchaseStage } from './data';
import { aOrAn } from '../../../../packages/db/src/insight/rules-shared';
import { readOrders } from '../../../web/unstitched-orders-sql.mjs';

const NO_RESULT_DAYS = 56; // seo-overview.mjs: tracked reads the last 2 × 28 days
const FIX = 'This lists the site\'s events and what each means (cvl_forms does the same for forms); setting one is cvl_set_event_meaning or cvl_set_form_purpose, which need pages:write and the owner\'s yes.';

/**
 * Review of #1870: the next step says only what the mapping and the stamps show, counted as cvl_kpi counts orders
 * (data.ts; unstitched-orders-sql.mjs): the team's own visits left out, an order with no visit said apart. No step set
 * to count; a step no visitor outside the team ever reached; orders in the window with no visit to tie them to; or
 * real stamps only before the window.
 */
async function nextNoResults(ctx: Parameters<McpTool['run']>[0], r: { one: string; many: string }, siteType: string | null): Promise<{ tool: string; args_prefilled: Record<string, never>; why: string }> {
  const step = (why: string, tool = 'cvl_event_meanings') => ({ tool, args_prefilled: {}, why });
  const stage = await purchaseStage(ctx);
  if (stage === null) return step(`Nothing on this site is set to count as ${aOrAn(r.one)}, so search can't be judged by ${r.many}. ${FIX}`);
  const [real] = await ctx.db.query<{ ever: boolean }>(
    'select exists (select 1 from events_v2 where workspace_id = $1 and stage_id = $2::uuid and not is_internal) as ever', [ctx.workspaceId, stage]);
  if (!real?.ever) return step(`A step counts as ${aOrAn(r.one)} here, and no visitor outside your own team has ever reached it: the event or form set to count has never fired for them, or none is set yet. ${FIX}`);
  const now = new Date();
  const orders = await readOrders((sql: string, p: unknown[]) => ctx.db.query(sql, p), ctx.workspaceId, stage,
    new Date(now.getTime() - NO_RESULT_DAYS * 86_400_000).toISOString(), now.toISOString(), purchaseWords(siteType)); // CVL-572 #1824: the site's own words
  const noVisit = orders?.without_visit?.orders ?? 0;
  if (noVisit > 0) {
    return step(`${noVisit} ${noVisit === 1 ? r.one : r.many} in the last ${NO_RESULT_DAYS} days came with no visit to tie ${noVisit === 1 ? 'it' : 'them'} to, so search can't be judged by ${noVisit === 1 ? 'it' : 'them'}: no visit in that time became ${aOrAn(r.one)}. cvl_kpi counts ${noVisit === 1 ? 'it' : 'them'} in its orders, apart from any rate.`, 'cvl_kpi');
  }
  if ((orders?.visits ?? 0) > 0) return step(`No visit counted in the last ${NO_RESULT_DAYS} days became ${aOrAn(r.one)}. ${FIX}`);
  return step(`${r.many[0]!.toUpperCase()}${r.many.slice(1)} were recorded on this site before the last ${NO_RESULT_DAYS} days, and none since: what counts may have stopped firing (a moved thank-you page, a checkout on another site), or there were truly none. ${FIX}`);
}

export const seoOverview: McpTool = {
  ...spec('cvl_seo_overview'),
  async run(ctx) {
    const o = await readOverview(ctx.db, ctx.workspaceId);
    const r = RESULTS[(o.siteType ?? 'unknown') as keyof typeof RESULTS] ?? RESULTS.unknown;
    const snake = (s: string) => s.replace(/-/g, '_');
    return {
      answer: seoOverviewAnswer(o, r),
      site_type: o.siteType ?? null,
      search_console: snake(o.searchConsole),
      window: { ...o.window, basis: snake(o.window.basis) },
      // CVL-399 item 14: how old the Search Console window is (null without one).
      search_console_age: searchConsoleAge(o.search?.to),
      // CVL-969: Search Console's newer days, not final yet (0597): summed apart, never in search, up, down or moves.
      provisional: o.provisional ?? null,
      search: o.search ? { from: o.search.from, to: o.search.to, clicks: o.search.clicks, impressions: o.search.impressions, prev_clicks: o.search.prevClicks, prev_impressions: o.search.prevImpressions } : null,
      from_search: { visits: o.fromSearch.visits, results: o.fromSearch.results, prev_visits: o.fromSearch.prevVisits, prev_results: o.fromSearch.prevResults, tracked: o.fromSearch.tracked, result_word: r.many },
      pages: o.pages ? { measure: o.pages.measure } : null,
      up: o.pages?.up ?? [],
      down: o.pages?.down ?? [],
      // S25b: the room's "Your next 3 moves", each with the room's own words.
      moves: (o.moves ?? []).map((m) => {
        const w = seoMoveLine(m, r);
        return { kind: m.kind, page: m.page, query: m.query, position: m.position ?? null, views: m.views, clicks: m.clicks ?? null, lost: m.lost ?? null,
          rate: m.rate, ranked_by: m.unit === 'views' ? 'google_views' : 'google_views_x_page_conversion', lever: w.lever, facts: w.facts, action: w.action,
          // CVL-482 1.1: a recover move's place before, and the searches that lost the page the most views (when stored).
          ...(m.kind === 'recover' ? { prev_position: m.prevPosition ?? null, lost_searches: m.lostSearches ?? null } : {}) };
      }),
      // CVL-482 Q14: pages shown less while their place held (fewer people searched) — the room's quiet notes, no action.
      notes: (o.notes ?? []).map((n) => ({ kind: n.kind, page: n.page, query: n.query, views: n.views, before: n.before, position: n.position,
        same_as_last_year: n.sameAsLastYear, note: seoDemandNote(n) })),
      // CVL-461 S21 (seo_change_push): the room's "Since last scan" card, counted once (seo-change-summary.mjs).
      ...(o.changes ? { since_last_scan: { fixed: o.changes.fixed.findings, fixed_pages: o.changes.fixed.pages, new: o.changes.new.findings,
        new_pages: o.changes.new.pages, checker_updated: o.changes.checker, unverified: o.changes.unverified, crawl_started_at: o.changes.startedAt, compared_with: o.changes.baseStartedAt,
        ...(o.changes.varies.length ? { varies_between_crawls: o.changes.varies, held_pages: o.changes.held } : {}) } } : {}),
      evidence: 'measured',
      // CVL-463 (#25): no result in 56 days is a step, never a verdict on the tag: a site may truly have had none.
      ...(o.fromSearch.tracked ? {} : { next: [await nextNoResults(ctx, r, o.siteType ?? null)] }),
    };
  },
};
