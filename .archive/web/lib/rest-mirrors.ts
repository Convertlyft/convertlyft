/**
 * Its own module so `distribution.ts` (llms-full.txt) can list these paths
 * without importing `tool-route.ts`, which pulls the MCP registry and the
 * database barrel.
 */
/** Spec-declared mirror paths this door did not serve for a token, and the
 *  tool each names. `/api/reports/kpi`, `/api/funnels`, `/api/issues`,
 *  `/api/board`, `/api/memory` and `/api/sessions-summary` have their own
 *  archived implementations and are not here. */
export const MIRRORS_TO_TOOLS: ReadonlyMap<string, readonly string[]> = new Map([
  ['/api/workspaces', ['cvl_workspaces_list']],
  ['/api/proposals', ['cvl_proposals_list']],
  ['/api/replays', ['cvl_replays_list']],
  ['/api/connections', ['cvl_connections_list']],
  ['/api/install-verify', ['cvl_install_verify']],
  ['/api/seo/rank', ['cvl_seo_rank']],
  ['/api/seo/keywords', ['cvl_seo_keywords']],
  ['/api/seo/competitors', ['cvl_seo_competitors']],
  ['/api/seo/backlinks', ['cvl_seo_backlinks']],
  ['/api/seo/audit', ['cvl_seo_audit']],
  ['/api/seo/ai', ['cvl_seo_ai']],
  // The SEO room rebuild (2026-10-07): the room's reads, same 307.
  ['/api/seo/flow', ['cvl_seo_flow']],
  ['/api/seo/keyword', ['cvl_seo_keyword']],
  ['/api/seo/opportunities', ['cvl_seo_opportunities']],
  ['/api/seo/brief', ['cvl_seo_brief']],
  ['/api/seo/agency-matrix', ['cvl_seo_agency_matrix']],
  // Q48/Q49 (2026-10-14): the site's sitemaps as Search Console reports them.
  ['/api/seo/sitemaps', ['cvl_seo_sitemaps']],
  // Agent Surface S8: one moment of a visit, and the Funnels and Paths reports.
  ['/api/replays/moment', ['cvl_replay_moment']],
  ['/api/reports/funnel', ['cvl_funnel_report']],
  ['/api/reports/page-flow', ['cvl_paths']],
  // Agent Surface S7: one page's heatmap, as data and a picture.
  ['/api/reports/page-heatmap', ['cvl_heatmap']],
  // CVL-388 S9: What to do — the to-dos, and one to-do (its id rides on as todo_id).
  ['/api/todos', ['cvl_todos_list']],
  ['/api/todos/[id]', ['cvl_todo_detail']],
]);
