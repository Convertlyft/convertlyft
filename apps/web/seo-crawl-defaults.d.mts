// Hand-written declarations for seo-crawl-defaults.mjs (CVL-872), so packages/db's crawl doors read the big-crawl
// rule and its one refusal line from the room's own module without checkJs over the .mjs.
export declare const CRAWL_DEFAULT: Readonly<{ schedule: string; maxPages: number }>;
export declare const CRAWL_PAGE_STEPS: readonly number[];
export declare const BIG_CRAWL: Readonly<{ over: number; maxSeconds: number; atOnce: number }>;
export declare function crawlSeconds(maxPages: number): number | null;
export declare const CRAWL_RUNNING_HOURS: number;
export declare function bigCrawlsAtOnce(env: Record<string, string | undefined> | undefined): number;
export declare function bigCrawlBusyReason(running: number): string;
export declare const BIG_CRAWLS_RUNNING_SQL: string;
export declare function bigCrawlsUnread(error: unknown): number;
