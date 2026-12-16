// Hand-written declarations for seo-logs.mjs (SEO S29; readLogs CVL-461 S49), for the MCP door.
export declare const WINDOW_DAYS: number;
export declare function planDay(
  span: { first: number; last: number },
  stored: Array<{ first: number; last: number }>,
): { plan: 'new' | 'replace' | 'add' | 'merge' | 'skip'; drop: Array<{ first: number; last: number }> };
/** The room's Server logs read (GET /seo/logs): seo-logs-view.mjs logsView's payload. */
export declare function readLogs(
  pool: { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> },
  ws: string,
  opts?: { env?: Record<string, string | undefined>; isFlagOn?: (pool: unknown, name: string) => Promise<boolean> },
): Promise<Record<string, any>>;
export declare function createLogRoutes(deps: Record<string, unknown>): (req: unknown, res: unknown, ws: string) => Promise<void>;
