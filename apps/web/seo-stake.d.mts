// Declarations for seo-stake.mjs (CVL-461 S14), for the MCP server's TypeScript.
export const STAKE_FLAG: string;
export const STAKE_DAYS: number;
export const STAKE_GSC_SQL: string;
export const STAKE_GSC_BLOB_SQL: string;
export interface StakeIndex {
  gsc: Map<string, { clicks: number; impressions: number }> | null;
  tracker: Map<string, { sessions: number; conversions: number }>;
  window: { google: { from: string; to: string } | null; tracker: { from: string; to: string } | null };
}
export function stakeIndex(gscRows: unknown[], pixel: unknown, siteUrl: unknown): StakeIndex;
export function stakeOf(issue: unknown, index: StakeIndex): {
  googleViews: number | null; googleClicks: number | null; visits: number; enquiries: number; pagesCounted: number; pagesComplete: false;
};
export function withStake<T>(blob: T, gscRows: unknown[]): T;
