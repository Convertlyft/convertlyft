// Hand-written declarations for seo-ai-retry.mjs (CVL-446 #16c), as ai-mention-rule.d.mts does for its rule.
export declare const AI_RETRY_DAYS: number;
export interface AiRetryState { failedOn: string[]; waiting: boolean; nextTryOn: string | null; sentence: string }
export declare function aiRetryState(failedOn: readonly string[], lastRead: string | null, today: string): AiRetryState | null;
