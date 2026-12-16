/**
 * The free scan's pages: the ONE number every reader of "how many pages a free scan reads" takes (CVL-568; epic
 * CVL-599 S5 changes it here). Its own module because crawl-jobs.ts (which re-exports it) is too heavy for /pricing's
 * bundle. apps/web/seo-reports.mjs (raw node) mirrors it, pinned by its test; the crawler's own cap is its SCAN_CONFIG.
 */
export const FREE_SCAN_PAGES = 25;
