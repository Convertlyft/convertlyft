// Types for rollup-mv-sql.mjs (D2/D3): the daily tables beside the materialized views. The driver
// is the structural seam both @convertlyft/db's driver and connect-server's store satisfy.
export interface DailyDriver {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
  transaction<T>(fn: (tx: DailyDriver) => Promise<T>): Promise<T>;
}

/** Both event views' rows for the days in [$2, $3) (rollup-mv.test.ts reads its plan). */
export declare const MV_EVENTS_SQL: string;
/** The day-range deletes a derive runs before it rebuilds: events, stage visitors, paths. */
export declare const MV_CLEAR_SQL: string[];
export declare function refreshDailyTables(driver: DailyDriver, ws: string, now: number): Promise<number | 'busy'>;
/** CVL-484: re-derive only rollup_daily_paths for a site's UTC days [lo, hi), under the refresh's lock. */
export declare function rederivePathsDays(driver: DailyDriver, ws: string, lo: string, hi: string): Promise<'ok' | 'busy'>;
/** CVL-582 S17c GATE 6: [lo, hi) minus the site's dropped months (YYYY-MM-01), as [from, to) day ranges. */
export declare function liveRanges(lo: string, hi: string, dropped: string[]): Array<[string, string]>;
export declare function refreshDailyRollupsAll(driver: DailyDriver): Promise<void>;
/** A read mark consumed exactly as it was read. */
export declare const MV_CONSUME_SQL: string;
/** CVL-994 (0606): the same consume, handing the day to the workbench job's queue in the same statement. */
export declare const MV_CONSUME_FAN_SQL: string;
/** CVL-994: the runtime flag that turns the hand-off (and the workbench job) on. */
export declare const WB_MARKS_FLAG: string;
