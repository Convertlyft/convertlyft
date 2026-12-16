// Types for seo-native-summary.mjs: packages/db/src/crawl-jobs.ts (refreshCrawlJob) stores a done crawl_jobs run's
// findings with the same function the web door uses (CVL-616).

/** The room's stored shape of one crawl (`native-1`): run, counts, issues, score, crawler verdict, never the analysis. */
export type NativeSummary = { contract: 'native-1'; issues: unknown[]; documents: number | null } & Record<string, unknown>;
export declare const STORE_CRAWL_SUMMARY_SQL: string;
export declare function nativeSummary(status: unknown): NativeSummary;
export declare function crawlJobSummary(status: unknown): NativeSummary & { links: null };
export declare function notAssessedOf(analysis: unknown): { botProtection: number; rateLimit: number } | null;
export declare function storeCrawlSummary(
  query: (sql: string, params: unknown[]) => Promise<unknown>,
  ws: string,
  jobId: string,
  status: unknown,
): Promise<NativeSummary>;
