export type PlatformStat = { display: string; floor: number };
export type PlatformStats = { events: PlatformStat; visits: PlatformStat; websites: PlatformStat; audits: PlatformStat; as_of: string; updated_at: string };
export declare const DISPLAY: RegExp;
export declare function updatedLine(at: unknown): string;
export declare const PLATFORM_STATS_URL: string;
export declare function readPlatformStats(url?: string, fetchImpl?: typeof fetch): Promise<PlatformStats | null>;
export declare function fillPlatformStats(html: string, stats: PlatformStats | null): string;
export declare function fillStatLine(html: string, stats: PlatformStats | null): string;
