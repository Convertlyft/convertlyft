// Hand-written declarations for kpi-sql.mjs (see explore-sql.d.mts).
export declare const KPI_RAW_SQL: string;
export declare const KPI_ROLLUP_SQL: string;
export declare const KPI_STATE_SQL: string;
/** CVL-1035: the visit figures from the rollups up to sessions_through plus the sessions after it. */
export declare const KPI_ROLLUP_SESSIONS_SQL: string;
/** CVL-1035 (Q95): the parts of that read that grow with the window, each a statement of its own, boxed. */
export declare const KPI_VISITORS_SQL: string;
export declare const KPI_FROM_GOOGLE_SQL: string;
export declare const KPI_EVENTS_SQL: string;
export declare const KPI_ENGAGED_SQL: string;
export declare const PART_TIMEOUT_MS: number;
/** A boxed part: its fields are null when it ran out of time, and it is named in `unread`. */
export type KpiPart = 'visitors' | 'from_google' | 'events' | 'engaged';
export declare const NOT_READ_IN_TIME: Readonly<Record<KpiPart, string>>;
/** Postgres's statement timeout, or Vercel's 10 s query_timeout. */
export declare function isTimeout(err: unknown): boolean;
/** CVL-1035: cvl_sessions_summary's figures over the same rows. */
export declare const SESSIONS_ROLLUP_SQL: string;
/** CVL-1035: not-a-visit sessions and likely-bot visits in the window, a statement of its own. */
export declare const KPI_LEFT_OUT_SQL: string;
export declare const LEFT_OUT_TIMEOUT_MS: number;
export declare const LEFT_OUT_UNCOUNTED: string;
type Q = (sql: string, params: unknown[]) => Promise<Array<Record<string, unknown>>>;
/** Runs `run(q)` as its own statement under a statement timeout of `ms`. */
export type KpiBox = <T>(ms: number, run: (q: Q) => Promise<T>) => Promise<T>;
export declare function boxOn(driver: { transaction<T>(fn: (tx: { exec(sql: string): Promise<void>; query<R>(sql: string, p?: unknown[]): Promise<R[]> }) => Promise<T>): Promise<T> }): KpiBox;
export interface SessionsDays {
  sessions: number;
  converted: number;
  crashed: number;
  avg_engaged_ms: number | null;
  engaged_ms_median: number | null;
  by_channel: Array<{ channel: string; sessions: number; converted: number }>;
  /** Null when its own statement ran out of time. */
  not_a_visit_sessions: number | null;
}
export declare function readSessionsDays(q: Q, workspaceId: string, fromDay: string, toDay: string, zone: string, now?: Date, box?: KpiBox): Promise<SessionsDays | null>;
/** The visit figures over a CTE `s` of sessions (visitor_id, is_visit, likely_bot, converted, crashed, engaged_ms). */
export declare const SESSION_FIELDS: string;
export declare const SESSION_DERIVED: string;
export declare function kpiDays(from: string | null, to: string | null, now?: Date): [string, string] | null;
export interface KpiSqlTotals {
  /** CVL-1035: null when its boxed part ran out of time (`unread` names it), as purchase_events, lcp_* and from_google. */
  visitors: number | null;
  sessions: number;
  /** CVL-1035: null when its own statement (KPI_LEFT_OUT_SQL, boxed) ran out of time. */
  not_a_visit_sessions: number | null;
  /** CVL-921 S11: visits left out as likely bots. Null as above. */
  likely_bot_visits: number | null;
  /** CVL-1035: visitors are the rollups' sketch estimate, not a count. */
  visitors_estimated: boolean;
  /** CVL-1035: the visit figures came from the rollups (the bot-free session rule), not every session. */
  sessions_rollup: boolean;
  converted_sessions: number;
  errored_sessions: number;
  purchase_events: number | null;
  engaged_ms_median: number | null;
  lcp_p75_ms: number | null;
  lcp_samples: number | null;
  /** CVL-388 S10 (cvl_kpi home): visits from Google search, and visits by device. */
  from_google: number | null;
  phones: number;
  computers: number;
  unknown_devices: number;
  /** Whether the rollups answered (else every event of the window). */
  rollup: boolean;
  /** CVL-1035 (Q95): the boxed parts that ran out of time; empty when every figure was read. */
  unread: KpiPart[];
}
export declare function readKpiTotals(
  q: (sql: string, params: unknown[]) => Promise<Array<Record<string, unknown>>>,
  workspaceId: string,
  purchaseStageId: string | null,
  opts: { from: string | null; to: string | null; includeInternal: boolean; source?: string | null; campaign?: string | null },
  now?: Date,
  box?: KpiBox,
): Promise<KpiSqlTotals | null>;
export declare function readKpiDays(
  q: (sql: string, params: unknown[]) => Promise<Array<Record<string, unknown>>>,
  workspaceId: string,
  purchaseStageId: string | null,
  fromDay: string,
  toDay: string,
  zone: string,
  now?: Date,
  box?: KpiBox,
): Promise<KpiSqlTotals>;
/** CVL-582 S17c (rollup-core-sql.mjs): a raw read over a month this site archived refuses, naming the months. */
export declare class ArchivedWindow extends Error {
  readonly code: 'archived';
  readonly months: string[];
  constructor(months: string[]);
}
export declare function refuseArchived(
  run: (sql: string, params: unknown[]) => Promise<Array<Record<string, unknown>>>,
  ws: string,
  from: string | null | undefined,
  to: string | null | undefined,
  now?: Date,
): Promise<void>;
/** CVL-582 S17c GATE 8: the archive sentences (owner-words ARCHIVE, held equal by archive-words-s17c.test.ts). */
export declare function archivedLine(months: string[]): string;
export declare function archivedSinceLine(month: string): string;
export declare function archivedComparisonLine(months: string[]): string;
export declare function asComparisonRefusal(error: unknown): never;
/** CVL-582 S17c GATE 7b: the month an all-time reader counts from, and the line that says so; null when nothing is archived. */
export declare function archivedSince(
  run: (sql: string, params: unknown[]) => Promise<Array<Record<string, unknown>>>,
  ws: string,
): Promise<{ month: string; line: string } | null>;
