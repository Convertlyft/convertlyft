// Hand-written declarations for seo-overview.mjs (CVL-388 S25), for the MCP door.
export interface OverviewMover { page: string; now: number; before: number; change: number }
export interface Overview {
  siteType: string | null;
  searchConsole: 'connected' | 'waiting' | 'no-property' | 'reconnect' | 'not-connected';
  /** Review e: waiting, and Search Console's daily read failed before any number arrived. */
  captureFailed: boolean;
  /** CVL-1019: the failure is Google refusing the connected account on this property. */
  captureRefused: boolean;
  window: { from: string; to: string; days: number; basis: 'search-console' | 'last-28-days' };
  search: { from: string; to: string; clicks: number; impressions: number; prevClicks: number; prevImpressions: number } | null;
  /** CVL-969: Search Console's days after search.to, not final yet (gsc_page_day_fresh, 0597); null without any. */
  provisional: { from: string; to: string; days: number; clicks: number; impressions: number } | null;
  fromSearch: { visits: number; results: number; prevVisits: number; prevResults: number; tracked: boolean };
  pages: { measure: 'clicks' | 'impressions'; up: OverviewMover[]; down: OverviewMover[] } | null;
  moves: Array<import('../../packages/db/src/owner-words').SeoMove & { stake: number | null; unit: 'results' | 'views'; before?: number }>;
  /** CVL-482 Q14: pages shown 30%+ less whose place held within 2 places (fewer people searched): a note, never a move. */
  notes: Array<{ kind: 'demand'; page: string; query: string | null; views: number; before: number; position: number; sameAsLastYear: string | null }>;
  /** CVL-461 S21 (seo_change_push): since the last scan, seo-change-summary.mjs; null while off or not compared. */
  changes: import('./seo-change-summary.mjs').ChangeSummary | null;
}
export declare const WINDOW_DAYS: number;
export declare const PAGE_MIN_CLICKS: number;
export declare const MOVERS: number;
export declare function movers(pages: Array<{ page: string; clicks: number; prevClicks: number; impressions: number; prevImpressions: number }>, measure: 'clicks' | 'impressions'): { up: OverviewMover[]; down: OverviewMover[] };
export declare function readOverview(db: { query(sql: string, params?: unknown[]): Promise<unknown> }, ws: string): Promise<Overview>;
