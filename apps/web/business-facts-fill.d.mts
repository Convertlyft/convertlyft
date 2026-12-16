// Hand-written declarations for business-facts-fill.mjs (CVL-750), so connect-server's review route uses the fill's own
// on-check and page cap without checkJs over the .mjs.
export declare const BUSINESS_FACTS_FLAG: string;
export declare const FACT_PAGES_PER_CRAWL: number;
export declare const FACT_READ_TIMEOUT_MS: number;
export declare const FACT_BUDGET_MS: number;
export declare function businessFactsSiteFlag(ws: string): string;
export declare function businessFactsOn(isFlagOn: ((pool: any, name: string) => unknown) | undefined, pool: any, ws: string): Promise<boolean>;
export declare function factPages(rows: any[], siteUrl: string, cap?: number): any[];
export declare function fillBusinessFacts(q: (sql: string, params?: unknown[]) => Promise<any[]>, ws: string, runId: string, deps?: Record<string, any>): Promise<any>;
export declare const FACT_CATCH_UP_MS: number;
export declare function catchUpBusinessFacts(deps: { q: (sql: string, params?: unknown[]) => Promise<any[]>; [k: string]: any }): Promise<{ sites: number; failed?: number; stopped?: boolean }>;
