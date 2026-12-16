// Hand-written declarations for seo-brief-sweep.mjs (#7), for the watch sweep (notify-sweep.ts).

export interface SweepPool {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}
export interface BriefMaker {
  advance(ws: string, loc: number, keyword: string, opts?: { onBusy?: () => void }): Promise<string>;
}

export declare const BRIEF_SWEEP_CAP: number;
export declare const BRIEF_MAX_AGE_HOURS: number;
export declare const BRIEF_SWEEP_DEADLINE_MS: number;
export declare const BRIEF_SWEEP_POOL: number;
export declare const SUGGESTION_RETRIES: number;
export declare const PRESSED_WINDOW_MINUTES: number;
export declare const PRESSED_WAITING_SQL: string;
export declare function sweepCanAdvance(env: Record<string, string | undefined>): boolean;
export declare const DIDNT_FINISH: { start: string; finish: string; age: string };
export declare function sweepStuckBriefs(deps: { pool: SweepPool; maker: BriefMaker; cap?: number; spiderReady?: boolean; deadlineMs?: number; pressedOnly?: boolean }): Promise<{
  advanced: number;
  waiting: number;
  busy: number;
  failed: number;
  expired: number;
  retried: number;
}>;
