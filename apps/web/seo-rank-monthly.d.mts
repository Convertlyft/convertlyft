export const DAILY_DEPTH: number;
export const DEEP_DEPTH: number;
export const MONTHLY_WINDOW_DAYS: number;
export const MONTHLY_SQL: string;
export function monthlyKeywords(
  db: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  m: { workspaceId: string; locationCode: number; languageCode: string; device: string; keywords: readonly string[]; runDate?: string | null },
): Promise<Set<string>>;
