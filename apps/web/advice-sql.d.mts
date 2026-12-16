// Hand-written declarations for advice-sql.mjs (CVL-462 row 26), so the machine door (apps/mcp-server, TypeScript
// without allowJs) runs the dashboard's query rather than its own copy.

/** One row, `blob`: `{ readings: [{ path, element, clicks, depthPct, visitors, reached }] }`. $1 = workspace id. */
export const ADVICE_SQL: string;
