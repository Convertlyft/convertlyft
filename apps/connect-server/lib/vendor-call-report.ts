import type { VendorCallFacts, VendorCallHook } from '../../../packages/db/src/vendor-calls.ts';
import { recordVendorCall, type VendorCallPool } from '../../web/vendor-calls.mjs';
import { captureAndSend } from '../../../packages/db/src/server-errors.ts';

/**
 * 0265 — ONE REPORT PER HTTP ATTEMPT to OpenRouter, whatever became of it.
 *
 * The hook is where `recordVendorCall` hangs: the row it writes is the credit
 * charge and the figure the daily reconciliation checks against the vendor's
 * own invoice. A hook that throws is logged, never allowed to fail the answer.
 * Shared by the Ask route and narration calls (ask-narrate.ts).
 */

export const OPENROUTER_CHAT_PATH = '/chat/completions';

/** What OpenRouter puts on a completions reply and on every stream chunk
 *  besides the text: the generation id, the model it actually served, and
 *  (on the last chunk) the token counts beside the cost. */
export interface VendorReplyMeta {
  id?: string;
  model?: string;
  usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number };
}

const whole = (n: unknown): number | null => (Number.isSafeInteger(n) && (n as number) >= 0 ? (n as number) : null);

/**
 * The hook a connect-server caller hands its model calls: every call this
 * turn/draft makes is one vendor_calls row on the site under `feature` ('ask',
 * 'content-draft', 'error-fix-draft'; null site + 'ask-guide' for the public
 * lane), which is what charges the credits. The turn's own `cost_usd` stays
 * as its figure; the charge is here.
 */
export function askLedgerHook(store: VendorCallPool, workspaceId: string | null, feature: string): VendorCallHook {
  return (facts) => recordVendorCall(store, { ...facts, workspaceId, feature });
}

export function vendorCallReporter(hook: VendorCallHook | undefined, modelRequested: string) {
  return async (facts: Partial<VendorCallFacts> & { status: string }): Promise<void> => {
    if (!hook) return;
    try {
      await hook({ vendor: 'openrouter', endpoint: OPENROUTER_CHAT_PATH, modelRequested, costUsd: null, ...facts });
    } catch (error) {
      console.error('[ask] the vendor call hook failed:', (error as Error).message);
      // The spine, PR3: the hook is the charge, so a failure is a call nobody paid for.
      await captureAndSend('connect', error, { signal: 'ask.vendor_call_unbilled', vendor_status: facts.status });
    }
  };
}

/** The reply's own facts: served model, generation id, tokens and cost. A
 *  reply without a cost reports an UNKNOWN cost (null), never zero. */
export function replyFacts(
  meta: VendorReplyMeta | null | undefined,
  costUsd: number | null = typeof meta?.usage?.cost === 'number' ? meta.usage.cost : null,
): Omit<Partial<VendorCallFacts>, 'status'> {
  return {
    model: typeof meta?.model === 'string' ? meta.model : null,
    vendorRequestId: typeof meta?.id === 'string' ? meta.id : null,
    inputTokens: whole(meta?.usage?.prompt_tokens),
    outputTokens: whole(meta?.usage?.completion_tokens),
    costUsd,
    costSource: costUsd === null ? null : 'vendor',
  };
}
