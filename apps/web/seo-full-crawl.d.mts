export declare const FULL_CRAWL_SQL: string;
export declare const LATEST_RUN_FROM: string;
export declare const FULL_SHOWN_FROM: string;
export function isFullCrawl(run: unknown): boolean;
export function withRecheck<T>(full: T, recheck: unknown): T;
export function auditTruth<T>(full: T, recheck?: unknown): T;
