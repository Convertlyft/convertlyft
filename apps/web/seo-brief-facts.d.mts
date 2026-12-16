// Hand-written declarations for seo-brief-facts.mjs (CVL-388 S26), so the MCP server's cvl_seo_brief can import it
// without checkJs over the .mjs.
type Db = { query: (sql: string, params?: unknown[]) => Promise<unknown> };
export declare const SEARCHES: number;
export declare const KEEP_POSITION: number;
export declare const MIN_PAGE_VISITS: number;
export type Benchmark = {
  pages: number;
  words: { median: number; min: number; max: number; of: number; estimated: true } | null;
  answerQuestions: number;
  searchInTitle: number;
  schema: Array<{ type: string; pages: number }>;
};
export declare function benchmark(facts: unknown, keyword: string): Benchmark | null;
export declare function readBriefFacts(db: Db, ws: string, brief: Record<string, unknown>): Promise<Record<string, unknown>>;
