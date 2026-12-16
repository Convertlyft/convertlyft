// Hand-written declarations for seo-room-audit-line.mjs (CVL-500 B).
type Db = { query: (sql: string, params?: unknown[]) => Promise<unknown> };
type Facts = { pages: number; finishedAt: string | null; first: boolean };
export type AuditLine =
  | ({ kind: 'done'; issues: number; youFix: number; developer: number; maybeExpected?: true } & Facts)
  | { kind: 'failed' }
  | null;
export declare const SET_ASIDE_FLAG: string;
export declare const AUDIT_LINE_CACHE_BYTES: number;
export declare function auditLineCacheBytes(): number;
export declare function setAuditLineCacheCap(bytes: number): void;
export declare function readAuditLine(db: Db, ws: string, opts?: { isFlagOn?: (db: any, name: string) => Promise<boolean>; onPurpose?: string[]; marked?: Set<string> | Map<string, unknown> }): Promise<AuditLine>;
export declare function readSetupFacts(db: Db, ws: string, loc: number): Promise<{ keywords: number; competitors: number; searchConsole: boolean }>;
export declare function lastCrawlOf(db: Db, ws: string): Promise<{ startedAt: string; status: 'running' | 'done' } | null>;
export declare function onPurposeOf(db: Db, ws: string): Promise<string[]>;
export declare function marksOf(db: Db, ws: string): Promise<Map<string, Set<string>>>;
export declare function readAuditLineRoom(db: Db, ws: string, p?: Record<string, unknown>, opts?: { isFlagOn?: (db: any, name: string) => Promise<boolean> }): Promise<{ lastCrawl: { startedAt: string; status: 'running' | 'done' } | null; audit: AuditLine }>;
