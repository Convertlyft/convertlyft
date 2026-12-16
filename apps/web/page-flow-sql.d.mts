// Hand-written declarations for page-flow-sql.mjs (see explore-sql.d.mts).
/** The Paths page's one read: $1 workspace, $2 from, $3 to (days in the site’s report zone, K2). One `blob` row: { totals, pages }. */
export declare const PAGE_FLOW_SQL: string;
export declare const PAGE_FLOW_MAX_DAYS: number;
/** [from, to] when the window is 1..PAGE_FLOW_MAX_DAYS days; throws otherwise. */
export declare function pageFlowSpan(from: string, to: string): [string, string];
