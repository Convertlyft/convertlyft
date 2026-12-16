// Hand-written declarations for ai-mention-rule.mjs, so the TypeScript half of
// the AI visibility lane (`lib/ai-visibility-run.ts`) imports a checked surface
// rather than an implicit `any` — the same arrangement `seo-client.d.mts` makes
// for the transport, and for the same reason: the rule is authored in .mjs
// because the owner-pressed action cannot import TypeScript at runtime.

export interface AiMentionSource {
  domain: string | null;
  url: string | null;
  title: string | null;
}

export interface AiMentionRow {
  /** Lowercased, or 'unknown' when the vendor named no platform. */
  platform: string;
  question: string | null;
  /** Named in the answer, or cited in its sources. Never the vendor's word. */
  mentioned: boolean;
  sources: AiMentionSource[];
  excerpt: string | null;
}

export declare const AI_MENTION_SOURCE_CAP: number;
export declare const AI_MENTION_EXCERPT_CHARS: number;

export declare function mentionRow(query: string, item: unknown): AiMentionRow;
export declare function mentionRows(query: string, results: unknown): AiMentionRow[];

/** U10 — the cap on a stored raw reply, in JSON characters. */
export declare const AI_RAW_REPLY_CHARS: number;
/** U10 — what the provider sent, as stored on the pull row (`raw_reply`). */
export declare function rawReplyForStorage(posted: { results?: unknown; emptyTasks?: unknown }): Record<string, unknown>;
