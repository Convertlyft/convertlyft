// Hand-written declarations for the part of seo-ai-locations.mjs the TypeScript run reads (CVL-446 #16d).
export interface AiLocation { code: number; name: string; languages: ReadonlyArray<{ code: string; name: string }> }
export declare const AI_LOCATIONS: readonly AiLocation[];
export declare const US_ENGLISH: { readonly location: number; readonly language: string };
export declare const CHATGPT_MARKET: { readonly location: number; readonly language: string };
export declare function aiLocation(code: number | string | null | undefined): AiLocation | null;
export declare function aiPlatformsFor(location: number | string | null | undefined, language: string | null | undefined): string[];
export declare function defaultAiPlace(market: { locationCode?: number | null; languageCode?: string | null } | null | undefined): { location: number; language: string };
export declare const WEB_SEARCH_COUNTRIES: readonly string[];
export declare function searchesFrom(model: string, country: string | null | undefined): boolean;
export declare function cleanCountry(value: unknown): string | null;
export declare function isoOfLocation(code: number | string | null | undefined): string | null;
