// Hand-written declarations for seo-recheck-first.mjs, for the server door (packages/db/src/spider-crawl.ts, CVL-461 S19).
type Pool = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };
export declare const RECHECK_FIRST_FLAG: 'seo_recheck_first';
export declare function priorityRun(ctx: { isFlagOn?: (pool: any, name: string) => Promise<boolean> }, pool: Pool, ws: string): Promise<string | null>;
