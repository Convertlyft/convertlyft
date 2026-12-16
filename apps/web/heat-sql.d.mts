// Hand-written declarations for heat-sql.mjs (see explore-sql.d.mts), so the MCP server's click-map tool
// (CVL-898) runs the Heatmaps page's own statement without pulling checkJs over the .mjs surface.
/** $1 workspace, $2 path, $3 from, $4 to, $5 kind, then the segments (null = all): $6 device, $7 channel, $8 campaign, $9 is_returning, $10 country. */
export declare const HEAT_ELEMENTS_SQL: string;
export declare const HEAT_KINDS: string[];
/** The longest range one click-map read covers. */
export declare const HEAT_MAX_DAYS: number;
/** A site is recording click positions when it stored some in this many days. */
export declare const HEAT_RECORDING_DAYS: number;
/** The route's parameters after $1: [path, device, kind, from, to, channel, campaign, returning, country]. Throws on bad input. */
export declare function heatClickParams(url: URL, dates: readonly string[]): Array<string | boolean | null>;
/** $1 workspace. One `blob` row: { markers }. */
export declare const HEAT_MARKERS_SQL: string;
/**
 * $1 workspace, $2 path, $3 device, $4 kind, $5 from, $6 to (report days, inclusive), then the segments (null = all):
 * $7 channel, $8 campaign, $9 returning, $10 country. One `blob` row.
 */
export declare const HEAT_CLICK_SQL: string;
/** HEAT_CLICK_SQL without `snapshots` (CVL-898): the same parameters, the same counts, no recording picked. */
export declare const HEAT_CLICK_COUNTS_SQL: string;
