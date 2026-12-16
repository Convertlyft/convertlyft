/**
 * ONE MODEL CALL OF ASK'S LOOP — a chat completion that may ask for tools (CVL-646, Ask S3).
 *
 * The same wire as the turn engine's own calls (ask-narrate.ts): native fetch to OpenRouter's completions endpoint
 * (vendor-endpoints.ts, so no host is spelled here), one vendor_calls row per HTTP attempt through the shared reporter
 * (vendor-call-report.ts), and an unknown cost recorded as unknown, never zero. What is new is only what a loop needs:
 * `tools` and `tool_choice` on the request, tool calls read off the reply, and the cached input tokens kept in the
 * row's meta (`cachedInputTokens`, the key the kill test prices from).
 *
 * NOT STREAMED. The worker writes each step when it ends and the client polls (ask-runner-contract.ts), so a stream
 * would buy nothing but parsing.
 */
import type { VendorCallHook } from '../../../packages/db/src/vendor-calls.ts';
import { recordVendorCall, type VendorCallPool } from '../../web/vendor-calls.mjs';
import { OPENROUTER_CHAT_PATH, replyFacts, vendorCallReporter, type VendorReplyMeta } from './vendor-call-report.ts';
import { vendorUrl } from './vendor-endpoints.ts';

const ENDPOINT = vendorUrl('openrouter', OPENROUTER_CHAT_PATH);

/**
 * One call's wall clock. Inside the step's lease (ask-runner.ts LEASE_SECONDS, 300 s) with room for the tool calls the
 * same step makes; the round-3 harness used the same 150 s. S2 sets a step timeout per lane from measurement.
 */
export const ASK_CALL_TIMEOUT_MS = 150_000;

/**
 * WHO PAYS FOR ASK'S MODEL CALLS: Convertlyft, on every row, until S9. Before S9 Ask runs only on the allowlisted test
 * workspaces (ASK_TEST_WORKSPACES), and the 0265 meter trigger posts no credit_ledger spend for a 'convertlyft' row
 * (packages/db/tests/ask-worker-vendor-calls-0533.test.ts pins that).
 */
// S9 (CVL-654) switches this to the wallet
export const ASK_BILLED_TO = 'convertlyft' as const;
/**
 * The action kind on every Ask row. None of 0376's kinds names Ask (The Chat's own rows carry none); 'background' is
 * the kind the kill-test harness records for its arms, and recordVendorCall absorbs it like ASK_BILLED_TO.
 */
// S9 (CVL-654) switches this to the wallet
export const ASK_ACTION_KIND = 'background' as const;
/** The feature (and credit_ledger action) Ask's rows file under, as The Chat's do. */
export const ASK_FEATURE = 'ask';

export interface ChatToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ChatToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ChatTool {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  /** Left out entirely when the step may not read (an answer-only step): a model offered no tools cannot call one. */
  tools?: ChatTool[];
  toolChoice?: 'auto' | { type: 'function'; function: { name: string } };
  maxTokens: number;
  reasoningEffort?: 'low' | 'medium' | null;
  /** Small facts for the vendor_calls row (step number, attempt). */
  meta?: Record<string, unknown>;
  /** CVL-647: Stop. The loop aborts the call that is out when the turn is cancelled. */
  signal?: AbortSignal;
}

export interface ChatReply {
  /** The reply's text, trimmed; '' when it wrote none. */
  text: string;
  toolCalls: ChatToolCall[];
  finishReason: string | null;
  /** The model the vendor served. */
  model: string | null;
  costUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
}

export type AskChat = (req: ChatRequest) => Promise<ChatReply>;

interface CompletionReply extends VendorReplyMeta {
  usage?: VendorReplyMeta['usage'] & { prompt_tokens_details?: { cached_tokens?: number } };
  choices?: Array<{ message?: { content?: string | null; tool_calls?: ChatToolCall[]; refusal?: string | null }; finish_reason?: string | null }>;
  error?: { message?: string };
}

const whole = (n: unknown): number | null => (Number.isSafeInteger(n) && (n as number) >= 0 ? (n as number) : null);

/**
 * The loop's model call against OpenRouter. Throws on a transport failure, an HTTP error, a timeout or a vendor error
 * in the body — each is reported to the hook first — so the loop can record the step as failed and retry it.
 */
export function openRouterChat(opts: { key: string; fetchImpl: typeof fetch; onVendorCall?: VendorCallHook; timeoutMs?: number }): AskChat {
  return async (req) => {
    const report = vendorCallReporter(opts.onVendorCall, req.model);
    // CVL-770: how long the model took, on every row (meta.latencyMs), so a turn's time splits into model and tools.
    const started = Date.now();
    const timed = () => ({ ...(req.meta ?? {}), latencyMs: Date.now() - started });
    let res: Response;
    try {
      res = await opts.fetchImpl(ENDPOINT, {
        method: 'POST',
        headers: { authorization: `Bearer ${opts.key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: req.model,
          messages: req.messages,
          max_tokens: req.maxTokens,
          // CVL-647 (review r2 M8): the standard tier, never the workspace's default (priority/ultrafast bill above the
          // pinned prices in model-prices.ts).
          service_tier: 'default',
          ...(req.reasoningEffort ? { reasoning: { effort: req.reasoningEffort } } : {}),
          ...(req.tools ? { tools: req.tools, tool_choice: req.toolChoice ?? 'auto' } : {}),
        }),
        signal: req.signal
          ? AbortSignal.any([AbortSignal.timeout(opts.timeoutMs ?? ASK_CALL_TIMEOUT_MS), req.signal])
          : AbortSignal.timeout(opts.timeoutMs ?? ASK_CALL_TIMEOUT_MS),
      });
    } catch (cause) {
      await report({ status: 'transport', meta: timed() });
      throw cause;
    }
    if (!res.ok) {
      await report({ status: `http_${res.status}`, meta: timed() });
      throw new Error(`ask loop: the model responded ${res.status}`);
    }
    const body = (await res.json().catch(() => null)) as CompletionReply | null;
    const cachedInputTokens = whole(body?.usage?.prompt_tokens_details?.cached_tokens);
    if (!body || body.error || !Array.isArray(body.choices)) {
      await report({ status: 'refused', ...replyFacts(body), meta: { ...timed(), cachedInputTokens } });
      throw new Error(`ask loop: ${body?.error?.message ?? 'the model sent a reply with no choices'}`);
    }
    const facts = replyFacts(body);
    const choice = body.choices[0];
    // A MODEL REFUSAL IS A FAILED CALL (review #7): a content filter, or a refusal in the message, is never an answer.
    // Priced and recorded as 'refused' (the vendor billed it), then thrown for the loop to retry.
    const refusal = typeof choice?.message?.refusal === 'string' && choice.message.refusal.trim() !== '' ? choice.message.refusal : null;
    if (choice?.finish_reason === 'content_filter' || refusal) {
      await report({ status: 'refused', ...facts, meta: { ...timed(), cachedInputTokens } });
      throw new Error(`ask loop: the model refused (${refusal ? refusal.slice(0, 200) : 'content filter'})`);
    }
    await report({ status: 'ok', ...facts, meta: { ...timed(), cachedInputTokens } });
    return {
      text: typeof choice?.message?.content === 'string' ? choice.message.content.trim() : '',
      toolCalls: Array.isArray(choice?.message?.tool_calls) ? choice.message.tool_calls : [],
      finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : null,
      model: facts.model ?? null,
      costUsd: facts.costUsd ?? null,
      inputTokens: facts.inputTokens ?? null,
      outputTokens: facts.outputTokens ?? null,
      cachedInputTokens,
    };
  };
}

/**
 * The worker's ledger hook: every model call of one turn is a vendor_calls row on its site, keyed to the turn
 * (action_id = turn_id), billed to Convertlyft until S9.
 */
export function askTurnLedgerHook(pool: VendorCallPool, workspaceId: string, turnId: string): VendorCallHook {
  return (facts) => recordVendorCall(pool, {
    ...facts, workspaceId, feature: ASK_FEATURE, billedTo: ASK_BILLED_TO, actionId: turnId, actionKind: ASK_ACTION_KIND,
  });
}
