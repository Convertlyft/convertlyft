// Hand-written declarations for seo-sql.mjs, so TypeScript consumers (the MCP
// server's SEO tools) can import the blobs without pulling checkJs over the
// .mjs surface. Each export is one SQL string returning a single `blob` row.
export declare const SEO_RANK_SQL: string;
/** One market's 90-day rank history: $1 workspace, $2 market key (location|language|device). */
export declare const SEO_RANK_HISTORY_SQL: string;
/** The validated `market` query param, or null. */
export declare function rankHistoryParams(searchParams: URLSearchParams): [string | null];
export declare const SEO_KEYWORDS_SQL: string;
export declare const SEO_COMPETITORS_SQL: string;
export declare const SEO_BACKLINKS_SQL: string;
export declare const SEO_AUDIT_SQL: string;
export declare const SEO_AI_SQL: string;
export declare const SEO_CONNECTIONS_SQL: string;
export declare const SEO_STATUS_SQL: string;
export declare const SEO_INSIGHT_SQL: string;
