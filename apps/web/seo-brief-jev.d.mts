// Hand-written declarations for seo-brief-jev.mjs (CVL-626 B3), for the weekly calibration (scripts/insight/jev-calibrate.ts)
// and the tests.

export type BriefJevKind = 'brief:blank' | 'brief:fabrication' | 'brief:competitor';
export interface BriefJevKindSpec { question: string; answers: readonly string[]; action: string; criteria: Record<string, string> }
export interface BriefJevItem { kind: BriefJevKind; item: string; page?: { url: string; title: string; h1: string } }
export type BriefJevAsk = (question: string, state: unknown, answers: string[],
  opts: { criteria: Record<string, string>; onScores: (s: { confidence: number | null; probabilities: Record<string, number> | null }) => void; onCall: (facts: Record<string, unknown>) => Promise<void> }) => Promise<string | null>;
export type BriefJevResult = { judged: number; acted: number } | { judged: 0 } | { skipped: 'off' | 'rate' | 'judged' | 'error' };

export declare const BRIEF_JEV_FEATURE: string;
export declare const BRIEF_JEV_PROMPT: string;
export declare const PER_KIND: number;
export declare const AT_ONCE: number;
export declare const PER_HOUR: number;
export declare const KINDS: Readonly<Record<BriefJevKind, BriefJevKindSpec>>;
export declare function itemsOf(suggestions: unknown, topUrls: unknown, facts?: unknown): BriefJevItem[];
export declare function briefJudge(deps: {
  q: (sql: string, params?: unknown[]) => Promise<any[]>;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  ask?: BriefJevAsk | null;
  wordModel?: string | null;
}): (ws: string, loc: number, b: { id: string; build_id?: string | null; keyword: string; top_urls?: unknown; facts?: unknown },
  suggestions: unknown, source: unknown, siteType: string | null) => Promise<BriefJevResult>;
export declare const JUDGE_PER_TICK: number;
export declare function judgeEndedBriefs(deps: {
  q: (sql: string, params?: unknown[]) => Promise<any[]>;
  env?: Record<string, string | undefined>;
  ask?: BriefJevAsk | null;
  spider?: unknown;
  wordModel?: string | null;
  limit?: number;
  until?: number;
}): Promise<{ judged: number; briefs: number; skipped: number; off?: true }>;
