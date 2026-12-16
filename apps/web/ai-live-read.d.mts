// Hand-written declarations for ai-live-read.mjs (CVL-446 #16d), as ai-mention-rule.d.mts does for its rule.
export declare const LIVE_QUESTIONS: number;
export declare const SCRAPER_PATH: string;
export declare const RESPONSES_PATH: string;
export declare const RESPONSES_MODEL: string;
export declare const RESPONSES_MAX_TOKENS: number;
export declare const ENGINES: { readonly scraper: string; readonly responses: string };
export declare const ENGINE_NAMES: Readonly<Record<string, string>>;
export interface LiveRow { platform: string; question: string; mentioned: boolean; cited: boolean; named: boolean; sources: Array<{ domain: string | null; url: string | null; title: string | null }>; excerpt: string | null }
export declare function siteOf(domain: string): { domain: string };
export declare function isSiteHost(sourceDomain: string | null | undefined, domain: string): boolean;
export declare function namesSite(text: string | null | undefined, domain: string): boolean;
export declare function scraperRow(question: string, result: unknown, domain: string): LiveRow | null;
export declare function responsesRow(question: string, result: unknown, domain: string): LiveRow | null;
export declare function liveQuestion(keyword: string, countryName: string | null): string;
export declare function mentionKind(stored: { sources?: unknown; mentioned?: boolean } | null, domain: string): 'cited' | 'named' | 'neither';
export declare const KIND_WORDS: Readonly<Record<'cited' | 'named' | 'neither', string>>;
export declare function liveSentence(rows: readonly LiveRow[], asked: number, placeName: string | null): string;
