// Hand-written declarations for seo-room-reads.mjs (SEO room rebuild), so the MCP
// server's room tools can import the handlers without checkJs over the .mjs.
type Db = { query: (sql: string, params?: unknown[]) => Promise<unknown> };
type Out = Promise<Record<string, unknown>>;
export declare const PAGE: number;
export declare const FLOW_STEPS: readonly string[];
export declare function marketOf(db: Db, ws: string, market: unknown): Promise<number>;
export declare function readFlow(db: Db, ws: string): Out;
export declare function readKeywords(db: Db, ws: string, p?: Record<string, unknown>): Out;
export declare function gscHealth(db: Db, ws: string): Promise<{ status: string; capturedThrough: string | null; lastAttemptAt: string | null; captureFailed: boolean; captureRefused: boolean } | null>;
export declare function readKeyword(db: Db, ws: string, p?: Record<string, unknown>): Out;
export declare function topTen(pageJson: unknown): Array<{ position: number; url: string | null; domain: string; title: string | null; description: string | null }>;
export declare function readCompetitors(db: Db, ws: string, p?: Record<string, unknown>): Out;
export declare function readCompetitorPages(db: Db, ws: string, p?: Record<string, unknown>): Out;
export declare function readCompetitorCompare(db: Db, ws: string, p?: Record<string, unknown>): Out;
export declare function readOpportunities(db: Db, ws: string, p?: Record<string, unknown>): Out;
export declare function readBrief(db: Db, ws: string, p?: Record<string, unknown>): Out;
/** S1b: one state per brief — complete · needs_facts (CVL-544: [Fill in: …] gaps left) · preparing · thin · retry; null = no brief. */
export declare function briefState(status: string | null | undefined, suggestions: string | null | undefined, fillIns?: number | null): 'complete' | 'needs_facts' | 'preparing' | 'thin' | 'retry' | null;
export declare const COMPLETE_BRIEF_SQL: string;
export declare function readDrafts(db: Db, ws: string, p?: Record<string, unknown>): Out;
