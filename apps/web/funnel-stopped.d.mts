// Hand-written declarations for funnel-stopped.mjs (see explore-sql.d.mts).
export declare const STOPPED_BUDGET_MS: number;
export declare function readStopped(
  run: (sql: string, params: unknown[]) => Promise<any[]>,
  o: { ws: string; from: string; to: string; steps: object[]; device?: string; at: number; cursor?: string | null; deadline: number },
): Promise<{ sessions: any[]; next: string | null; unread: Array<{ day: string; reason: string }>; saleSteps: string[] }>;
