// Hand-written declarations for seo-brief-read.mjs (CVL-461 S16/S8), for the MCP door.
export declare const BRIEF_READ_FLAG: string;
export interface BriefReadTime { waitingSeconds: number | null; ahead: number | null; queuedSeconds: number | null; readSeconds: number | null }
export declare function readTiming(status: unknown): { waiting: { queuedAt: number; ahead: number | null } | null; queuedSeconds: number | null; readSeconds: number | null } | null;
export declare function readTimeView(stored: unknown, runId: string | null, nowMs?: number): BriefReadTime | null;
export declare function readBriefRead(db: { query(sql: string, params?: unknown[]): Promise<unknown> }, ws: string, briefId: string): Promise<BriefReadTime | null>;
