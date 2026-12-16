/**
 * The over-ceiling refusal, written once for every door (MCP/API backlog
 * 2026-10-10, item 6).
 *
 * A refusal that only says "too big, narrow it" sends a model guessing. This
 * one names each top-level key with its size, the smallest answer `fields` can
 * reach, says plainly when no selection fits, and names the tool to use
 * instead when the tool declares one.
 */

export interface CeilingInput {
  tokens: number;
  payload: unknown;
  ceiling: number;
  narrowWith?: readonly string[];
  /** Keys `fields` can never drop: the door's own list plus the tool's. */
  pinned: readonly string[];
  alternate?: string;
  estimate: (value: unknown) => number;
}

export function ceilingRefusal(input: CeilingInput): { message: string; detail: Record<string, unknown> } {
  const { tokens, payload, ceiling, estimate } = input;
  const narrowing = [...(input.narrowWith ?? []), 'fields'];
  const record =
    typeof payload === 'object' && payload !== null && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;

  const keys = record
    ? Object.entries(record)
        .map(([key, value]) => ({ key, tokens: estimate({ [key]: value }) }))
        .sort((a, b) => b.tokens - a.tokens)
    : [];
  const pinnedOnly: Record<string, unknown> = {};
  if (record) for (const key of input.pinned) if (key in record) pinnedOnly[key] = record[key];
  // The smallest selection `fields` can make: the pinned keys plus the
  // smallest key that is not pinned (a selection names at least one key).
  const free = keys.filter((k) => !input.pinned.includes(k.key));
  const smallest = free.length ? free[free.length - 1]! : null;
  const minimal = record
    ? estimate(smallest ? { ...pinnedOnly, [smallest.key]: record[smallest.key] } : pinnedOnly)
    : tokens;
  const fits = record !== null && minimal <= ceiling;

  const n = (v: number) => v.toLocaleString('en-US');
  const sizes = keys.slice(0, 8).map((k) => `${k.key} ~${n(k.tokens)}`).join(', ');
  const message = [
    `this answer is about ${n(tokens)} tokens, over the ${n(ceiling)} ceiling, so it was not sent rather than cut short — a truncated answer reads like a complete one.`,
    keys.length ? `Its keys: ${sizes}.` : '',
    fits
      ? `With fields, the smallest answer is about ${n(minimal)} tokens. Narrow it with ${narrowing.join(', ')}.`
      : `No choice of fields brings it under the ceiling (the smallest is about ${n(minimal)} tokens).` +
        (input.narrowWith?.length ? ` Narrow it with ${input.narrowWith.join(', ')} instead.` : ''),
    input.alternate ? `${input.alternate} answers the same question in less.` : '',
  ]
    .filter(Boolean)
    .join(' ');

  return {
    message,
    detail: {
      code: 'response_too_large',
      message,
      tokens_estimated: tokens,
      token_ceiling: ceiling,
      key_tokens: Object.fromEntries(keys.map((k) => [k.key, k.tokens])),
      min_tokens_with_fields: minimal,
      fields_can_fit: fits,
      narrow_with: narrowing,
      ...(input.alternate ? { alternate_tool: input.alternate } : {}),
    },
  };
}
