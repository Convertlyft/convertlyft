// Hand-written declarations for sources-sql.mjs (see explore-sql.d.mts), so the MCP tools run
// Traffic › Sources' own statement (CVL-388 S15a).
/** The nine sources, in the page's order. */
export declare const SOURCE_CODES: string[];
export declare const SOURCES_LIMIT: number;
/** Sources shown only where the window has such visits (organic_shopping). */
export declare const SHOWN_WHEN_ANY: string[];
export declare const SOURCES_MAX_DAYS: number;
/** $1 ws, $2/$3 report days (zoned). One `blob`: {sources:[{source,visits,conversions}], pages:[{source,path,visits,conversions}]}. */
export declare const SOURCES_SQL: string;
export declare const SOURCES_RAW_SQL: string;
export declare const SOURCES_PARITY_RAW_SQL: string;
export declare const SOURCES_PARITY_ROLLUP_SQL: string;
export declare const LIKELY_BOTS_DIRECT_SQL: string;
export declare const LIKELY_BOTS_SQL: string;
