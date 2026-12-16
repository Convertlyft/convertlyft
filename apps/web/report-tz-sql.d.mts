// Hand-written declarations for report-tz-sql.mjs (see explore-sql.d.mts).
/** Where a report statement's zone goes: $1's report zone as a subquery, which zoned() replaces with the literal. */
export declare const REPORT_TZ: string;
/** An IANA-shaped name: the only text zoned() puts into SQL. */
export declare const ZONE_RE: RegExp;
/** `sql` with its zone in place. Throws on a zone not shaped like an IANA name. */
export declare function zoned(sql: string, zone: string): string;
/** The report zone of workspace $1, as column `tz`. */
export declare const REPORT_ZONE_SQL: string;
/** The report zone of the workspace `ws` (a SQL expression for its id), as a scalar subquery. */
export declare function reportTz(ws: string): string;
/** The instant a report day (a date expression) starts, in the statement's report zone. */
export declare function reportDayStart(d: string): string;
