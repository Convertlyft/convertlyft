export declare const REOFFER_MAX: number;
export declare const REOFFER_GAP_DAYS: number;
export declare const REVERSE_TRIAL_REASON: string;
export declare const REOFFER_REASON: string;
export declare const REOFFER_STATE_SQL: string;
export declare function reofferAvailable(row: Record<string, unknown> | null | undefined, now?: Date, env?: Record<string, string | undefined>): boolean;
export declare function reofferSentence(limitFact: string): string;
