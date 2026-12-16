// Types for seo-serp-site.mjs: lib/dataforseo-rank.ts (the rank cron) reads a result's site the way the room does (CVL-621).
export type SerpSite = { url: string | null; domain: string | null; unresolved: boolean };
export declare function isGoogleWrapper(url: unknown): boolean;
export declare function serpItemSite(item: unknown): SerpSite;
export declare function siteFields(item: unknown): { url: string | null; domain: string | null; unresolved?: true };
/** CVL-788: one results page's organic rows, each site named by serpItemSite, its breadcrumb kept for a brief. */
export declare function serpOrganic(items: unknown[] | null | undefined): Array<SerpSite & { position: number; title: string | null; description: string | null; breadcrumb: string | null }>;
export declare function serpQuestions(items: unknown[] | null | undefined): string[];
