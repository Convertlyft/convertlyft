// Hand-written declarations for seo-change-summary.mjs (CVL-461 S21), for the bell's sweep and the MCP door.
export interface ChangeCount { findings: number; pages: number }
export interface ChangeSummary {
  runId: string | null; startedAt: string | null; baseStartedAt: string | null;
  fixed: ChangeCount; new: ChangeCount; checker: number; unverified: number; withheld: number; held: number; varies: string[];
}
type Db = { query(sql: string, params?: unknown[]): Promise<unknown> };
export declare const CHANGE_PUSH_FLAG: string;
export declare const RUN_CHANGES_SQL: string;
export declare function changeSummary(changes: unknown): ChangeSummary | null;
export declare function changePushOn(db: Db): Promise<boolean>;
export declare function readRunChangeSummary(db: Db, ws: string, runId: string): Promise<ChangeSummary | null>;
export declare function readChangeSummary(db: Db, ws: string, before?: string | null): Promise<ChangeSummary | null>;
export declare function sinceLastScanLine(c: { fixed: ChangeCount; new: ChangeCount }): string;
export declare function somethingChanged(c: ChangeSummary | null): boolean;
export declare function briefingChanges(db: Db, ws: string, before?: string | null): Promise<Record<string, unknown> | null>;
