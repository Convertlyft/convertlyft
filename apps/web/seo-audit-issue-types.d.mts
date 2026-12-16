// Hand-written declarations for seo-audit-issue-types.mjs, so the MCP server's cvl_seo_audit can
// count expected pages the way Site audit does (pp972) without checkJs over the .mjs.
type Pool = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };
export declare const EXPECTED_NOINDEX: { readonly issues: readonly string[]; readonly types: readonly string[] };
export declare function issueTypesFor(
  pool: Pool, env: Record<string, string | undefined>, ws: string,
  run: { task_id: string | null; provider: string | null; status: string | null; rows_elsewhere: boolean },
  ids: string[],
  opts?: { isFlagOn?: (pool: any, name: string) => Promise<boolean> | boolean },
): Promise<{ runId: string | null; inUse: boolean; available: boolean; issues: { issueId: string; total: number; expected: { type: string; count: number; urls: string[] }[] }[] }>;
export declare function issueTypesState(
  pool: Pool, env: Record<string, string | undefined>, ws: string,
  run: { task_id: string | null; provider: string | null; rows_elsewhere: boolean },
): Promise<{ inUse: boolean; available: boolean }>;
/** CVL-463 item 27: the owner's decisions Site audit's counts apply (on purpose; pages left out, via issueTypesFor). */
export declare function auditDecisions(
  pool: Pool, env: Record<string, string | undefined>, ws: string,
  run: { task_id: string | null; provider: string | null; status: string | null; rows_elsewhere: boolean } | null,
  ids: string[],
  opts?: { isFlagOn?: (pool: any, name: string) => Promise<boolean> | boolean },
): Promise<{ onPurpose: string[]; leftOut: Record<string, { count: number; urls: string[] }> }>;
export declare function createAuditIssueTypesRoute(deps: { pool: Pool; env: Record<string, string | undefined>; isFlagOn?: (pool: any, name: string) => Promise<boolean> }): (res: unknown, ws: string, params: URLSearchParams) => Promise<void>;
export declare const ISSUE_PAGES_MAX: number;
export declare const ISSUE_TYPES_MAX: number;
export declare const ACCOUNT_PAGES: Readonly<Record<string, readonly string[]>>;
export declare function isAccountPage(pathKey: string | null | undefined, platform: string | null): boolean;
export declare const TRUSTED_TYPE_SQL: (t: string) => string;
export declare const NOT_A_PROBLEM: 'not_a_problem';
/** CVL-461 S29: noindex pages the crawler's page reader judged deliberate (seo_noindex_premark). */
export declare const PAGE_READER: 'page_reader';
export declare function readerJudged(rows: ReadonlyArray<{ url?: unknown; judged?: unknown; lang?: unknown }> | null | undefined, crawler?: { verifiedFields?: unknown } | null): Set<string>;
export declare const PREMARK_FLAG: 'seo_noindex_premark';
export declare function pageListed(pool: Pool, env: Record<string, string | undefined>, ws: string, issueId: string, page: string, runId?: string | null): Promise<boolean | null>;
export declare function pageMarks(pool: Pool, ws: string): Promise<Map<string, Set<string>>>;
export declare function countIssue(issueId: string, urls: string[], byUrl: Map<string, any>, platform?: string | null, marked?: Set<string>, reader?: Set<string>): {
  issueId: string; total: number; groups: { key: string; count: number }[]; expected: { type: string; count: number; urls: string[] }[];
};
