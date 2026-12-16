import type { NextHint } from './hints';
import { scrubCredits } from '../../../../packages/db/src/pricing-v2-scrub';
import type { ToolFailure, McpTool } from './registry';
import { isWriteTool } from './tool-surface';

/**
 * MCP/API backlog 2026-10-10 — the shape of what `callTool` sends back, kept
 * out of `transport.ts` so that file stays about the protocol.
 *
 *   items 12, 19  hints attach BEFORE `fields`, so `next` is selectable, and a
 *                 window handle already in the answer is not sent twice.
 *   item 107      every tool error carries `code` and `message`.
 *   item 87       a write is listed only when the credential holds its scopes.
 */

/** A tool this credential can run: it holds every scope the tool demands. */
export function usableWith(scopes: readonly string[]) {
  return (tool: Pick<McpTool, 'scopes'>): boolean => tool.scopes.every((scope) => scopes.includes(scope));
}

/**
 * Item 87: a write or spend this credential can never run is not listed (nor
 * found by search). A READ it lacks a scope for stays listed, marked
 * `usable: false` with the scope it needs, so the agent can learn what to ask
 * for (353's rule) without calling it to find out.
 */
export function listableWith(scopes: readonly string[]) {
  const usable = usableWith(scopes);
  return (tool: McpTool): boolean => !isWriteTool(tool) || usable(tool);
}

/** `_meta` for a listed read the credential cannot run yet. */
export function usabilityMeta(tool: Pick<McpTool, 'scopes'>, scopes: readonly string[] | null): Record<string, unknown> {
  if (scopes === null) return {};
  const missing = tool.scopes.filter((scope) => !scopes.includes(scope));
  return missing.length ? { 'com.convertlyft/usable': false, 'com.convertlyft/missing_scope': missing } : {};
}

function windowHandleOf(payload: Record<string, unknown>): string | null {
  const window = payload.window;
  const handle = typeof window === 'object' && window !== null ? (window as { handle?: unknown }).handle : undefined;
  return typeof handle === 'string' && handle !== '' ? handle : null;
}

/**
 * The payload with its `next` hints, before any `fields` selection. A hint
 * whose prefilled `window_handle` is the answer's own `window.handle` points at
 * it (`args_from_result`) instead of repeating it (item 12).
 */
export function withHints(payload: unknown, next: readonly NextHint[]): unknown {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload) || next.length === 0) return payload;
  const record = payload as Record<string, unknown>;
  const handle = windowHandleOf(record);
  const hints = next.map((hint) => {
    if (handle === null || hint.args_prefilled?.window_handle !== handle) return hint;
    const { window_handle: _same, ...rest } = hint.args_prefilled;
    return { ...hint, args_prefilled: rest, args_from_result: { window_handle: 'window.handle' } };
  });
  return { ...record, next: hints };
}

/** An `isError` tool result whose structured half always has `code` and `message`. */
export function toolError(code: string, message: string, extra: Record<string, unknown> = {}) {
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
    structuredContent: { ...extra, code: typeof extra.code === 'string' ? extra.code : code, message },
  };
}

/** A tool's own refusal: its prose and detail, with a code when it gave none. */
export function failureResult(error: ToolFailure) {
  return toolError('refused', error.message, scrubCredits((error.detail ?? {}) as Record<string, unknown>));
}
