/**
 * THE PINNED MODEL PRICES (CVL-712 #1954, CVL-647): USD per token for every model we route, so a call's worst case is
 * a real upper bound. From OpenRouter's public lists (GET /api/v1/models/<id>/endpoints, read 2026-11-01 07:10Z):
 *   - each price is the HIGHEST any default-routable endpoint bills (OpenRouter load-balances and falls back across
 *     them; the opt-in service tiers, flex and priority, are never requested and are left out);
 *   - input is max(prompt, input_cache_write): a call may write the prompt cache;
 *   - `tiers` are the long-prompt overrides (from `min_prompt_tokens` up), ascending.
 * One table: an operator run's narration bound and Ask's per-turn ceiling read the same prices. A model with no row,
 * or a 0 price anywhere, is NaN in callWorstUsd, so its call is refused, never guessed and never free. A new endpoint
 * priced above these would need this table re-read (the review's other option, provider.max_price, is not sent).
 */
export interface ModelPrice {
  prompt: number;
  completion: number;
  tiers?: ReadonlyArray<{ minPromptTokens: number; prompt: number; completion: number }>;
}

const M = 1e-6;
export const MODEL_USD_PER_TOKEN: Readonly<Record<string, ModelPrice>> = Object.freeze({
  // The operator classes (packages/db operator-routing.ts).
  'openai/gpt-5': { prompt: 1.375 * M, completion: 11 * M },
  'deepseek/deepseek-chat-v3.1': { prompt: 0.65 * M, completion: 1.7 * M },
  'google/gemini-2.5-flash': { prompt: 0.3 * M, completion: 2.5 * M },
  'anthropic/claude-fable-5': { prompt: 13.75 * M, completion: 55 * M },
  // Ask's lanes and their backups (apps/connect-server ask-lanes.ts, owner G5).
  'openai/gpt-6-luna': { prompt: 0.1375 * M, completion: 0.55 * M, tiers: [{ minPromptTokens: 272_000, prompt: 0.275 * M, completion: 0.825 * M }] },
  'openai/gpt-6.1-terra': { prompt: 1.5 * M, completion: 6 * M, tiers: [{ minPromptTokens: 272_000, prompt: 3 * M, completion: 9 * M }] },
  'openai/gpt-6.1-sol': { prompt: 2.75 * M, completion: 11 * M, tiers: [{ minPromptTokens: 272_000, prompt: 5.5 * M, completion: 16.5 * M }] },
  'anthropic/claude-haiku-5.5': { prompt: 0.1375 * M, completion: 0.55 * M, tiers: [{ minPromptTokens: 100_000, prompt: 0.6875 * M, completion: 2.75 * M }] },
  'anthropic/claude-sonnet-5.5': { prompt: 2.75 * M, completion: 11 * M },
});

const priced = (p: { prompt: number; completion: number }) => p.prompt > 0 && p.completion > 0 && Number.isFinite(p.prompt) && Number.isFinite(p.completion);

/**
 * The most one call can cost: its max_tokens out (OpenRouter counts reasoning inside it) and its request's bytes in, at
 * the highest tier those bytes could reach (a token is never smaller than a byte, so a request under a tier's
 * threshold in bytes can never be billed at it). NaN for a model with no price or a 0 price.
 */
export function callWorstUsd(model: string, promptBytes: number, maxTokens: number, table: Readonly<Record<string, ModelPrice>> = MODEL_USD_PER_TOKEN): number {
  const price = table[model];
  if (!price || ![price, ...(price.tiers ?? [])].every(priced)) return Number.NaN;
  const tier = [...(price.tiers ?? [])].reverse().find((t) => promptBytes >= t.minPromptTokens) ?? price;
  return maxTokens * tier.completion + promptBytes * tier.prompt;
}
