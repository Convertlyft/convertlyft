/**
 * 0265 — the shape of one recorded vendor call, shared by every caller.
 *
 * The WRITE lives in `apps/web/vendor-calls.mjs` (plain JavaScript, because
 * the SEO service runs without TypeScript and must share the one statement);
 * this file holds only the types, so the TypeScript apps, the operator package
 * and the worker scripts agree on the facts a call reports without any of
 * them importing an app module for a type.
 */

export type Vendor = 'openrouter' | 'dataforseo' | 'typesafe';

/** What the vendor said about one call, as the wrapper records it. */
export interface VendorCallFacts {
  vendor: Vendor;
  /** The vendor's path, e.g. '/chat/completions'. */
  endpoint?: string | null;
  modelRequested?: string | null;
  /** The model the vendor says it served, which is not always the one asked for. */
  model?: string | null;
  /** OpenRouter generation id / DataForSEO task id / the crawler's run id. */
  vendorRequestId?: string | null;
  /** 'ok' | 'http_<code>' | 'transport' | 'aborted' | 'refused'. Default 'ok'. */
  status?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  /** USD as the vendor reported it, or as estimated from tokens. Missing = unknown, never 0. */
  costUsd?: number | null;
  /** 'vendor' (the default when a cost is given) or 'estimated'. */
  costSource?: 'vendor' | 'estimated' | null;
  /** Small facts the columns do not hold: attempt number, task count, run id. */
  meta?: Record<string, unknown> | null;
}

export interface VendorCall extends VendorCallFacts {
  workspaceId: string | null;
  /** Doubles as the credit_ledger action: 'ask', 'ask-guide', 'content-draft', 'error-fix-draft', 'run:<run_type>'. */
  feature: string;
  /** 0314: who pays. 'account' (the default) is charged credits; 'convertlyft' is a cost we absorb
   *  — recorded against the workspace, never charged, not in its daily valve. */
  billedTo?: 'account' | 'convertlyft';
  /** 0330: the action this call was for; credits round once per action. */
  actionId?: string | null;
  /** 0330: what the owner pressed. 'background' (never pressed) is always absorbed — billedTo 'convertlyft'. */
  actionKind?: ActionKind | null;
}

/** 0330 + 0376 (vendor_calls.action_kind): what a call was for — the "Cost of actions" groups. */
export const ACTION_KINDS = ['plan', 'crawl', 'rank-check', 'research', 'ai-visibility', 'background', 'brief', 'jev-check', 'do-wording', 'explain-error', 'page-types', 'form-purpose', 'replay-summary', 'ask-guide'] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

/** The hook a vendor client offers its caller: fired once per HTTP attempt. */
export type VendorCallHook = (facts: VendorCallFacts) => void | Promise<void>;
