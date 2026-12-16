// Hand-written declarations for seo-research-door.mjs (Agent Surface S11), so the
// machine door (apps/mcp-server, TypeScript without allowJs) imports a typed
// surface. Declares only what that door uses.

/** pg-shaped: the SEO service's handlers read `{ rows }`. */
export interface PgShapedPool {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

export type ResearchRefusal = { _status: number; error: string; reason: string };

export declare const RESEARCH_RUN_TYPE: string;
export declare const DEFAULT_LOCATION_CODE: number;
export declare const RESEARCH_TASKS: Readonly<Record<string, { evidence: 'measured' | 'indexed' | 'modelled'; question(args: Record<string, unknown>): Record<string, unknown>; reserve(question: Record<string, unknown>): number }>>;
export declare function questionKey(tool: string, question: Record<string, unknown>): string;

export declare function createResearch(deps: {
  pool: PgShapedPool;
  env: Record<string, string | undefined>;
  dfsCtx?: { env?: Record<string, string | undefined>; baseUrl?: string; timeoutMs?: number; throttleWaitMs?: number };
  /** CVL-853: the task-mode results page (post is paid, read is free); default seo-flow-provider postSerpTask + seo-brief-serp readSerpTask. */
  serpTask?: {
    post(ctx: unknown, want: { keyword: string; locationCode: number; languageCode: string; device: string }): Promise<{ costUsd?: number; taskId: string }>;
    read(ctx: unknown, taskId: string): Promise<{ serp?: { organic: Array<Record<string, unknown>>; questions: string[] }; pending?: boolean; failed?: string }>;
  };
}): {
  run(ws: string, tool: string, args?: Record<string, unknown>): Promise<Record<string, unknown> | ResearchRefusal>;
  /** Backlog #90: whether a stored answer would be read, and the gate's worst case in dollars of provider cost. */
  estimate(ws: string, tool: string, args?: Record<string, unknown>): Promise<{ stored: boolean; usd_max: number } | ResearchRefusal>;
  configured: boolean;
};
/** CVL-446 #7b: the true over-the-limit refusal (used up, or only this lookup would go past it). */
export declare function overLimitReason(spentUsd: number, capUsd: number): string;
