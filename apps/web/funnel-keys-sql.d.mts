// Hand-written declarations for funnel-keys-sql.mjs (see explore-sql.d.mts).
export declare const FUNNEL_KEYS_SQL: string;
export declare const FUNNEL_MAX_DAYS: number;
export declare const FUNNEL_LIVE_MAX_PAGEVIEWS: number;
export declare const FUNNEL_SIZE_SQL: string;
/** [from, to] when the window is 1..FUNNEL_MAX_DAYS days; throws otherwise. */
export declare function funnelSpan(from: string, to: string): [string, string];
