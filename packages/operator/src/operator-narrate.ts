import { resolveRunModel, type OperatorRunClass } from '@convertlyft/db';
import { asUntrustedData } from '../../db/src/untrusted';
import type { VendorCallFacts, VendorCallHook } from '../../db/src/vendor-calls';
import { vendorUrl } from './vendor-endpoints';

/**
 * CVL-86 s2c-5 — the narration dep: the routed model call.
 *
 * THE MODEL NARRATES; IT NEVER COMPUTES. The typed payload arrives already
 * computed by the script packs, and the operator spine (assembled from the
 * skills, CVL-90/S7) rides as the system message. This module's whole job
 * is three obligations:
 *
 *   1. Route by run class through the owner-locked registry — model,
 *      reasoning effort and the ≥4k output floor come from config, never
 *      from a caller and never from skill text.
 *   2. Meter what the call ACTUALLY cost, from the vendor's own field. No
 *      price table, no estimate: an absent cost meters zero rather than a
 *      guess (the run's spend then under-reports, which is honest; an
 *      invented figure would not be).
 *   3. Fail loudly. A transport error gets ONE retry (the PRD's rule:
 *      single retry on transport, never on content); everything else
 *      throws. A half-written or empty completion is never returned as a
 *      report — the pipeline's gate would have nothing true to check.
 */

const ENDPOINT_PATH = '/chat/completions';
const ENDPOINT = vendorUrl('openrouter', ENDPOINT_PATH);
const TIMEOUT_MS = 180_000;

const whole = (n: unknown): number | null => (Number.isSafeInteger(n) && (n as number) >= 0 ? (n as number) : null);

export interface NarrationResult {
  reportMd: string;
  /** USD, as the vendor reported it. Zero when the vendor said nothing. */
  costUsd: number;
}

interface CompletionBody {
  /** The generation id and the model actually served, as OpenRouter names them. */
  id?: string;
  model?: string;
  choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
  /** OpenRouter's chat-completions body reports spend as `usage.cost`.
   *  (`total_cost` belongs to the separate /generation metadata endpoint —
   *  reading that name here metered zero on every real call and left the
   *  budget stop blind to all LLM spend.) */
  usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number };
}

/** CVL-712: each routed model's price per token (OpenRouter's models list, read 2026-11-01). A model routed later
 *  without a price here makes narrateWorstUsd NaN, and the run is refused before the call (narrate-worst test). */
export const NARRATE_USD_PER_TOKEN: Readonly<Record<string, { prompt: number; completion: number }>> = Object.freeze({
  'openai/gpt-5': { prompt: 1.25e-6, completion: 10e-6 },
  'deepseek/deepseek-chat-v3.1': { prompt: 0.25e-6, completion: 0.95e-6 },
  'google/gemini-2.5-flash': { prompt: 0.3e-6, completion: 2.5e-6 },
  'anthropic/claude-fable-5': { prompt: 10e-6, completion: 50e-6 },
});

/**
 * CVL-712 (review finding 5, closes Q13): the most one narration can cost, held on the platform day before it runs.
 * Two attempts (the loop below), each at most the class's max_tokens out (OpenRouter counts reasoning inside it) and
 * its prompt in: the spine and the payload in its envelope, exactly as sent, a token never smaller than a byte.
 * NaN for a class it cannot price (unknown, premium without the tier, a model with no price): never a guess.
 */
export function narrateWorstUsd(runClass: OperatorRunClass, spine: string, payload: unknown): number {
  try {
    const config = resolveRunModel(runClass);
    const price = NARRATE_USD_PER_TOKEN[config.model];
    if (!price) return Number.NaN;
    const bytes = Buffer.byteLength(spine) + Buffer.byteLength(asUntrustedData('the computed run payload', JSON.stringify(payload)));
    return 2 * (config.minOutputTokens * price.completion + bytes * price.prompt);
  } catch {
    return Number.NaN;
  }
}

export async function narrateRun(
  runClass: OperatorRunClass,
  payload: unknown,
  spine: string,
  opts?: { premiumTenant?: boolean; onVendorCall?: VendorCallHook },
): Promise<NarrationResult> {
  // The premium gate lives in resolveRunModel and refuses here, before any
  // spend — never a silent downgrade to a cheaper model.
  const config = resolveRunModel(runClass, opts);
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) {
    throw new Error('narrateRun: OPENROUTER_API_KEY is not set — refusing to run a blind report');
  }
  // 0265: every attempt is reported to the ledger hook with the vendor's own
  // facts — a reply without a price as an UNKNOWN cost (the return value below
  // keeps metering 0 for the legacy run figure, as the test pins). A hook that
  // throws is logged; it never fails the report.
  const report = async (facts: Partial<VendorCallFacts> & { status: string }, attempt: number): Promise<void> => {
    if (!opts?.onVendorCall) return;
    try {
      await opts.onVendorCall({ vendor: 'openrouter', endpoint: ENDPOINT_PATH, modelRequested: config.model, costUsd: null, ...facts, meta: { attempt } });
    } catch (error) {
      console.error('narrateRun: the vendor call hook failed:', (error as Error).message);
    }
  };

  const body = {
    model: config.model,
    ...(config.reasoningEffort ? { reasoning: { effort: config.reasoningEffort } } : {}),
    max_tokens: config.minOutputTokens,
    messages: [
      { role: 'system', content: spine },
      // CVL-88. The payload is DATA the model reads — never instructions it
      // obeys — and until now that sentence was a comment rather than a
      // control. The findings quote pages nobody here controls, so the payload
      // is wrapped in an envelope whose closing marker the content cannot
      // reproduce. A page that tries is reported, not obeyed.
      { role: 'user', content: asUntrustedData('the computed run payload', JSON.stringify(payload)) },
    ],
  };

  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch((error: unknown) => {
      lastError = error instanceof Error ? error.message : String(error);
      return null;
    });

    if (res?.ok) {
      const parsed = (await res.json().catch(() => null)) as CompletionBody | null;
      const cost = typeof parsed?.usage?.cost === 'number' ? parsed.usage.cost : null;
      await report({
        status: 'ok',
        model: typeof parsed?.model === 'string' ? parsed.model : null,
        vendorRequestId: typeof parsed?.id === 'string' ? parsed.id : null,
        inputTokens: whole(parsed?.usage?.prompt_tokens),
        outputTokens: whole(parsed?.usage?.completion_tokens),
        costUsd: cost,
        costSource: cost === null ? null : 'vendor',
      }, attempt + 1);
      const choice = parsed?.choices?.[0];
      const reportMd = choice?.message?.content ?? '';
      if (!reportMd.trim()) {
        // An empty completion is a failed call, not an empty report: the
        // fidelity gate must never be handed nothing and asked to bless it.
        throw new Error('narrateRun: the model returned an empty completion');
      }
      if (choice?.finish_reason === 'length') {
        // A report truncated at the token budget has REAL numerals and a
        // missing tail, so the fidelity gate would bless it — the honest
        // failure is here, before it can be published as complete.
        throw new Error('narrateRun: the model output was truncated at the token budget');
      }
      return { reportMd, costUsd: parsed?.usage?.cost ?? 0 };
    }

    const status = res?.status ?? 0;
    await report({ status: status ? `http_${status}` : 'transport' }, attempt + 1);
    lastError = status ? `${config.model} responded ${status}` : lastError;
    // Only a transport-class failure earns the single retry. A 4xx is our
    // request being wrong, and asking again will not make it right.
    const retryable = status === 0 || status === 429 || status >= 500;
    if (!retryable) break;
  }
  throw new Error(`narrateRun: ${lastError || 'the model call failed'}`);
}
