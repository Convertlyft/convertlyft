// Hand-written declarations for seo-crawl-config.mjs (CVL-461 S18), so the MCP door's cvl_run_crawl builds its crawl
// with the room's builder without checkJs over the .mjs.
type PgShapedPool = { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
export declare const CRAWL_MAX_PAGES: number;
export declare const ONE_CRAWL_CONFIG_FLAG: string;
export declare function savedCrawlCap(pool: PgShapedPool, ws: string): Promise<number | null>;
export declare function crawlPages(pool: PgShapedPool, ws: string, opts: { asked?: unknown; doorDefault?: number; oneConfig: boolean }): Promise<number>;
export declare function crawlExtras(pool: PgShapedPool, env: Record<string, string | undefined>, ws: string, crawlUrl: string, maxPages: number, opts?: { login?: boolean; readRules?: (pool: PgShapedPool, ws: string) => Promise<unknown[] | null> }): Promise<
  | { refused: string }
  | {
    refused?: undefined;
    custom: { config: Record<string, unknown>; count: number; skipped: string[] };
    customUnreadable: boolean;
    access: { state: string; config: Record<string, unknown>; login?: unknown };
    gsc: { seeds: string[]; reason: string | null; verified?: true };
    rules: Record<string, unknown>;
  }>;
