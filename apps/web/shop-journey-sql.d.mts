// Hand-written declarations for shop-journey-sql.mjs (see explore-sql.d.mts): the CVL-474 shop-journey reads.
/** $1 ws, $2/$3 instants. Rows {path, visits, converted}: landing pages of the window's visits. */
export declare const ENTRY_PAGES_SQL: string;
/** $1 ws, $2/$3 instants, $4 the page's address forms (text[]). One row {visits, converted}: visits that viewed it. */
export declare const VIEWED_PATH_SQL: string;
export type TrafficGroup = 'country' | 'hour' | 'device' | 'source' | 'landing_page';
export declare const TRAFFIC_GROUPS: TrafficGroup[];
/** $1 ws, $2/$3 instants (+ $4 the site's zone for hour). Rows {k, visits, converted, new_visits, engaged_ms_median}; k null = totals. */
export declare function trafficSql(group: TrafficGroup): string;
/** $1 ws, $2/$3 instants. Rows {currency, value, paid, ordered, visits}. */
export declare const CHECKOUT_VALUES_SQL: string;
export declare const PRESS_BEFORE_S: number;
export declare const PRESS_AFTER_S: number;
/** $1 ws, $2/$3 instants. One row {presses, unanswered, press_visits, press_visits_no_add, add_events, ms}. */
export declare const PRESS_SQL: string;
export declare const PRESS_BUTTONS_SQL: string;
export declare const PAY_TOP: number;
/** $1 ws, $2/$3 instants. One `blob`. */
export declare const PAYMENT_SQL: string;
export declare const SEARCH_ROWS: number;
/** $1 ws, $2/$3 instants, $4 the visitor floor. One `blob`. */
export declare const SITE_SEARCH_SQL: string;
/** $1 ws, $2/$3 instants, $4 event keys, $5 zone. Rows {d, n}: per day. */
export declare const EVENT_DAYS_SQL: string;
/** $1 ws, $2/$3 instants, $4 zone. Rows {d, n}: per day. */
export declare const VISIT_DAYS_SQL: string;
