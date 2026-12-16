// Hand-written declarations for page-types-sql.mjs (see explore-sql.d.mts).
/** What `?type=` may name on /page-types: the 17 types, or Not sorted yet. */
export declare const ROOM_TYPE_PARAM: string[];
/** server.mjs `extra` for /page-types: [type | null]; throws (a 400) on anything else. */
export declare function roomTypeParam(url: URL): [string | null];
export declare const WINDOW_DAYS: number;
export declare const LANE_LIMIT: number;
export declare const ROWS_LIMIT: number;
export declare const BADGE_PATHS: number;
/** GET /page-types: $1 workspace, $2 a card's type or null. One `blob` row. */
export declare const PAGE_TYPES_ROOM_SQL: string;
/** GET /page-types-badge: $1 workspace. One `blob` row: { needsYou, paths, days }. */
export declare const PAGE_TYPES_BADGE_SQL: string;
export declare const PATH_TYPES_LIMIT: number;
export declare const REPORT_MAX_DAYS: number;
/** server.mjs `extra` for /page-types-report: [from, to]; throws (a 400) on bad dates or a window past REPORT_MAX_DAYS. */
export declare function reportWindow(url: URL): [string, string];
/* [removed when published: a note that named a real site or a private business detail] */
export declare const PAGE_TYPES_REPORT_SQL: string;
/** The page-types job's visited addresses no crawl has read: $1 workspace, $2 limit, $3 cooldown days → { path_key, views } rows. */
export declare const VISITED_UNSORTED_SQL: string;
/** `?kind=` on /top-products → the page type it ranks. */
export declare const TOP_KINDS: { product: 'product'; category: 'category_listing' };
export declare const TOP_LIMIT: number;
/** server.mjs `extra` for /top-products: [type, from | null, to | null]; throws (a 400) on a bad kind or bad dates. */
export declare function topProductsParams(url: URL): [string, string | null, string | null];
/** The SQL twin of top-products.ts productGroupKey, over a text expression. */
export declare function groupKeySql(k: string): string;
/* [removed when published: a note that named a real site or a private business detail] */
export declare const TOP_PRODUCTS_SQL: string;
/** top-products.ts LOCALE_LANGUAGES (PT9's ISO 639-1 list), for the SQL group key. */
export declare const LOCALE_LANGUAGES: string[];
/** trust.ts trustedType in SQL, over a row alias: the trusted type, or null. */
export declare function trustedSql(alias: string): string;
/** CTEs `win (f, t)` and `v (k, views)`: the room's 30-day window and page views per path key; $1 = workspace (Show me, PT9). */
export declare const PAGE_VIEWS_CTES: string;
/** PT19: who set a page as a reader says it (set_by, set_by_label), over `t` and PAGE_TYPE_RULE_JOIN's `pr`. */
export declare const SET_BY_COLUMNS: string;
export declare const PAGE_TYPE_RULE_JOIN: string;
/** PT24: the owner's own type of `t`, live only: `ct.id`, `ct.name`. */
export declare const CUSTOM_TYPE_JOIN: string;
/** PT24: `?type=custom:<id>`, a type of the owner's own. */
export declare const CUSTOM_PARAM_RE: RegExp;
/** CVL-388 QA-094: the tail's lower bound as the SQL writes it (an InitPlan the planner cannot see). */
export declare const TAIL_BOUND: string;
/** `st.w` for workspace $1 (null: the rollup is not ready, every event is tail). */
export declare const PAGE_TYPES_TAIL_STATE_SQL: string;
/** TAIL_BOUND as a constant timestamptz literal; throws on anything but a timestamp. */
export declare function tailBoundLiteral(w: Date | string | null | undefined): string;
/** `sql` with its tail bound as a constant. */
export declare function withTailBound(sql: string, w: Date | string | null | undefined): string;
/** `st (w, sthru)`: the rollup watermarks of workspace $1, null while not ready (shared with friction-sql.mjs). */
export declare const stateCte: string;
