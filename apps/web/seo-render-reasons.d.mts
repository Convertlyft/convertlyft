// Hand-written declarations for seo-render-reasons.mjs (S19 words; CVL-461 S27), for the MCP door.
export type RenderReasonCode = 'on' | 'sample' | 'template-differs' | 'template-same' | 'template-unjudged' | 'off' | 'render-failed' | 'template-unrendered' | 'crawl-stopped' | 'no-document' | 'body-too-large' | 'logged-in' | 'template-links' | 'template-links-done';
export declare const RENDER_REASONS: Record<RenderReasonCode, { loaded: boolean; short: string; sentence: string }>;
export declare function renderSentence(reason: unknown): string | null;
export declare function renderedBecause(reason: unknown): string | undefined;
export declare function renderNote(decision: unknown, reason: unknown): { loaded: boolean; reason: string; short: string; sentence: string } | null;
