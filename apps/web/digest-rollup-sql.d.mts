// Hand-written declarations for digest-rollup-sql.mjs (see rollup-versions.d.mts).
/** CVL-863: sessions per stage of one funnel in one UTC day, rollup hours + raw tail; `estimated` past the sketch. */
export declare const DIGEST_STAGE_SESSIONS_SQL: string;
/** CVL-863: dead pages over the trailing UTC days, 'path' grain candidates + a per-path raw probe. */
export declare const DIGEST_DEAD_PAGES_SQL: string;
