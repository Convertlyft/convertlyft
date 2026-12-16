// Types for seo-link-gap-shown.mjs: the MCP cvl_seo_backlinks read filters the link gap as the room does (CVL-621 #3).
export type LinkGapRow = { referringDomain?: string; linksTo?: string[]; missingFrom?: unknown; spam?: number | null; rank?: number | null };
export declare const LOW_SPAM_MAX: number;
export declare function gapRows<T extends LinkGapRow>(linkGaps: readonly T[] | null | undefined, used: readonly string[] | null | undefined): Array<T & { linksTo: string[] }>;
export declare function gapHidden(linkGaps: readonly LinkGapRow[] | null | undefined, used: readonly string[] | null | undefined): { unvouched: number; spam: number };
