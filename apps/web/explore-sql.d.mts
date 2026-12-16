// Hand-written declarations for explore-sql.mjs, so TypeScript consumers (the
// MCP server's funnel report, Agent Surface S8) can import the funnel builder
// without pulling checkJs over the .mjs surface. Each *_SQL export is one SQL
// string; the re-exports keep the shapes of the modules they come from.
export declare const SESSION_EVENTS_SQL: string;
export declare const EVENTS_RECENT_LIMIT: number;
export declare const EVENTS_RECENT_TIERS: (string | null)[];
export declare const EVENTS_RECENT_SQL: string;
export declare const PATHS_SQL: string;
export declare const HEATMAP_META_SQL: string;
export declare const HEATMAP_SQL: string;
export declare const REPLAYS_SQL: string;
export declare const REPLAY_CHUNKS_SQL: string;
export declare const TEAM_SQL: string;
export declare const FLAGS_SQL: string;
export declare const HEATMAP_RECEIVED_SLACK: string;
export declare const HEATMAP_SIGNAL_SQL: string;
/** The Funnels page's query for 1-6 steps: $1 workspace, $2 from, $3 to (days in the site’s report zone, K2), then `stepParams`.
 *  Returns one `blob` row: { steps: number[], medianSeconds: (number|null)[], convertedEnd: number }.
 *  `steps` is [{ event, path? }]; it is typed `unknown` because it validates its own input
 *  and throws on junk: step count, event key, path filter or device. */
export declare function buildFunnelSql(
  steps: unknown,
  device?: string | null,
): { sql: string; stepParams: Array<string | string[]> };
/** CVL-388 S16: the 17 page types a page-group step may name (packages/db page-types PAGE_TYPES). */
export declare const FUNNEL_PAGE_TYPES: string[];
/** CVL-388 S16: how many more events one step may also count. */
export declare const MAX_STEP_OR_KEYS: number;
