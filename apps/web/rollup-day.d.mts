// Hand-written declarations for rollup-day.mjs (CVL-838), as the other apps/web modules ship theirs.
/** Anything with query/exec/transaction: the db package's PgDriver. */
interface Driver {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
  transaction<T>(fn: (tx: Driver) => Promise<T>): Promise<T>;
}
export declare function rollupDayOn(value?: string | null): boolean;
export declare const DAY_READ_MIN_DAYS: number;
export declare function localMidnight(h: string, z: string): string;
export declare function nextMidnight(m: string, z: string): string;
export declare const DAY_ROWS: string;
/** 21 Nov: whether site $1 has a marked built day (DAY_ROWS' own dz/ex); a read takes DAY_ROWS only when not. */
export declare const DAY_MARKED_SQL: string;
export declare function withDayRows(sql: string): string;
export declare function dayWindow(from: string | null | undefined, to: string | null | undefined): boolean;
export declare const DAY_DELETE_SQL: string;
export declare const DAY_BUILD_SQL: string;
/** CVL-866: the day build's per-statement timeout, the catch-up limit outside 02–04 UTC, and the marks read per run. */
export declare const DAY_BUILD_TIMEOUT_MS: number;
export declare const DAY_CATCHUP_MAX_DAYS: number;
export declare const DAY_MARKS_MAX: number;
/** CVL-981: the run counts' day_sites (first 20 sites) and day_sites_more. */
type DaySite = { rebuilt: number; marks_left: number | null; skipped: string | null };
export declare function daySitesCounts(sites: Array<DaySite & { ws: string }> | undefined): { day_sites?: Record<string, DaySite>; day_sites_more?: number };
export declare function buildDays(
  driver: Driver,
  ws: string,
  zone: string,
  opts?: { eventsWm?: string | null; deadline?: number; chunkDays?: number; backfill?: boolean; maxMarks?: number; waiting?: Set<string> },
): Promise<{ built: number; rebuilt: number; timeouts: string[]; skipped: 'site_deadline' | 'busy' | null; marksLeft: number | null }>;
/** CVL-866 (Orch 11 Nov): the "<site> <day>" pairs whose build timed out since the last 02:00 UTC. */
export declare const TIMED_OUT_DAYS_SQL: string;
export declare function timedOutDays(driver: Driver, now: number | string | Date): Promise<Set<string>>;
