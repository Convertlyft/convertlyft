// Declarations for todo-recheck.mjs (CVL-461 S10), for the TypeScript doors.
export const CONFIRM_FROM_RECHECK_FLAG: string;
export function recheckClaim(
  ctx: { pool: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }; env: Record<string, string | undefined>; isFlagOn?: (db: unknown, name: string) => Promise<boolean>; bust?: (ws: string) => void },
  ws: string,
  todo: { todoId: string; issueId: string | null },
  confirm: (v: { issueId: string; checkedAt: string; counts: { checked: number; fixed: number; stillThere: number; notReached: number }; pageCount: number }) => Promise<unknown>,
): Promise<null | { taskId: string; counts?: unknown; pageCount?: number; checkedAt?: string; outcome: unknown; reason?: string | null }>;
