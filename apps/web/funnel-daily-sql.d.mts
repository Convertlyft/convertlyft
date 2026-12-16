// Hand-written declarations for funnel-daily-sql.mjs (see explore-sql.d.mts).
export declare function stepsKey(steps: unknown[]): string;
export declare const FUNNEL_DAILY_READ_SQL: string;
export declare function readStoredFunnel(
  run: (sql: string, params: unknown[]) => Promise<any[]>,
  q: { ws: string; steps: unknown[]; from: string; to: string; today: string; device?: string | null },
): Promise<{ steps: number[]; medianSeconds: Array<number | null>; convertedEnd: number; stored: true } | null>;
export const RECENT_DAYS: number;
export const FUNNEL_NIGHT_UTC_HOUR: number;
export const FUNNEL_STORED_DAYS: number;
export function nightCount(q: { from: string; to: string; today: string; device?: string | null; now: number; zone: string }): { day: 'today' | 'tomorrow'; time: string } | null;
export function recentWindow(today: string): { from: string; to: string };
export const FUNNEL_RECENT_SQL: string;
export interface FunnelRecent { from: string; to: string; days: number; started: number; finished: number; rate: number | null; trend: Array<{ day: string; rate: number | null }> }
export function recentFromDays(days: Array<{ day: string; counts: number[] }>, win: { from: string; to: string }): FunnelRecent | null;
