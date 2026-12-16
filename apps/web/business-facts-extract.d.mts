// Hand-written declarations for business-facts-extract.mjs (CVL-750), so connect-server (the review route and its
// test) reads the reasons without checkJs over the .mjs. A fact's value is per kind, so it stays loose here.
export type ExtractedFact = { kind: string; subject: string; value: any; quote: string; usable: boolean; held_reason: string | null; [k: string]: any };
export declare const KINDS: string[];
export declare const CONFIRM_REASON: string;
export declare const CURRENCIES: string[];
export declare const REASONS: {
  readonly truncated: string; readonly twoValues: string; readonly amountUnclear: string; readonly notEnglish: string;
  readonly pageMark: string; readonly pageLine: string; readonly besideTable: string; readonly tables: string;
  readonly heading: string; readonly noHeader: string; readonly serviceHeader: string; readonly groupRow: string;
  readonly columnHeader: string; readonly besidePrice: string; readonly serviceMore: string; readonly currency: string;
};
export declare function extractFacts(markdown: unknown, opts?: Record<string, unknown>): ExtractedFact[];
