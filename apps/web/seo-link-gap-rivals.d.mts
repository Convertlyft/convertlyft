// Types for seo-link-gap-rivals.mjs: the MCP cvl_seo_backlinks read compares the rivals the room's Link gap uses (CVL-621 #3).
export declare const USED_RIVALS_SQL: string;
export declare const PROMOTED_RIVALS_SQL: string;
export declare function linkGapRivals(
  pool: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> },
  ws: string,
  locationCode: number | null | undefined,
): Promise<{ domains: string[]; list: 'used' | 'promoted' }>;
