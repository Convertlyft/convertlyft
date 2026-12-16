/**
 * HOW BIG AN ANSWER MAY BE, and what to tell a caller whose answer is too big.
 *
 * Ported from `.archive/web/lib/mcp/response-budget.ts`. The consumer of every
 * payload on this door is a context window, so size is a product constraint and
 * not an implementation detail — and the refusal below is written for a model,
 * because the model is the only party that can send a narrower second call.
 */
import type { McpTool } from './registry';
import { ceilingRefusal } from '../../../packages/tools/src/budget-refusal';

/**
 * The ceiling, in tokens, for one tool result.
 *
 * One number rather than a per-tool table, because a caller planning a chain of
 * calls needs to know the worst case without reading thirteen of them.
 */
export const RESPONSE_TOKEN_CEILING = 25_000;

/**
 * Bytes per token, for the estimate below.
 *
 * THIS IS AN ESTIMATE AND THE PAYLOAD SAYS SO by carrying the number rather
 * than a promise about it. Four characters per token is the published ratio for
 * English prose; JSON is denser in punctuation, so the estimate runs slightly
 * low on deeply nested objects and slightly high on long strings.
 */
export const BYTES_PER_TOKEN = 4;

/** How far `tokens_used` may sit from a real tokenizer's count. Stated here
 *  rather than left for a caller to discover. */
export const TOKEN_ESTIMATE_TOLERANCE = 0.25;

/**
 * The size of a payload, in tokens, as this server counts them.
 *
 * IT COUNTS THE PRETTY-PRINTED FORM, which is what the transport puts on the
 * wire — it indents deliberately, because the consumer is a language model and
 * not a parser. Counting the compact form would understate what the caller
 * actually pays by roughly a third on a nested payload, and a cost figure that
 * is cheaper than the bill is worse than none.
 *
 * ONE PASS (Agent Surface S11, D31): the count no longer rides in the payload
 * as `tokens_used` — it goes to `cvl_usage` — so there is nothing of its own
 * to size.
 */
export function estimateTokens(payload: unknown): number {
  const bare = JSON.stringify(payload ?? null, null, 2)?.length ?? 0;
  return Math.ceil(bare / BYTES_PER_TOKEN);
}

/**
 * The `fields` argument, advertised on every tool's schema by the transport.
 *
 * ONE declaration, because one place implements it. Thirteen copies typed into
 * thirteen schemas would be thirteen chances for one tool to be missing it and
 * for a model never to learn it could have asked for less.
 */
export function withFieldsArgument<
  T extends { type: 'object'; properties: Record<string, unknown> },
>(schema: T): T {
  return {
    ...schema,
    properties: {
      ...schema.properties,
      fields: {
        type: 'array',
        items: { type: 'string' },
        description: FIELDS_ARGUMENT_LINE,
      },
    },
  };
}

/** One line per schema (backlog item 8); the full guide is in the instructions. */
export const FIELDS_ARGUMENT_LINE =
  'Top-level keys to keep, e.g. ["kpis"] — envelope keys, not metric names. evidence, receipt_id and window are always kept.';

export type Shaped =
  | { ok: true; value: unknown; tokens?: number }
  | { ok: false; message: string; detail: Record<string, unknown> };

/**
 * Keys a `fields` selection may never drop.
 *
 * `evidence` is the honesty contract every tool result carries; removing it
 * would let a caller ask for a number with its provenance stripped, which is
 * the one thing this API does not do.
 *
 * `receipt_id` and `window` (backlog item 5): a figure narrowed away from its
 * receipt cannot be checked, and one narrowed away from its window is a number
 * about no stated period. Nothing else is pinned (item 2).
 */
export const ALWAYS_KEPT = ['evidence', 'receipt_id', 'window'] as const;

/**
 * Narrow a payload to the fields the caller named.
 *
 * TOP-LEVEL KEYS ONLY. A path syntax (`budget.minute.remaining`) is a query
 * language, and a query language is a thing to maintain, document and defend
 * against.
 *
 * An unknown name is a REFUSAL, not a silent omission. A model that misspells a
 * field and gets a smaller payload back learns nothing; one that is told which
 * fields exist sends a correct second call.
 */
export function selectFields(
  payload: unknown,
  fields: unknown,
  keep: readonly string[] = [],
): Shaped {
  if (fields === undefined || fields === null) return { ok: true, value: payload };
  if (!Array.isArray(fields) || fields.some((f) => typeof f !== 'string')) {
    return {
      ok: false,
      message: 'fields must be an array of field names, or absent for the whole payload',
      detail: { code: 'invalid_argument', argument: 'fields' },
    };
  }
  const asked = fields as string[];
  if (asked.length === 0) return { ok: true, value: payload };
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return {
      ok: false,
      message: 'this tool returns a value with no named fields, so fields cannot narrow it',
      detail: { code: 'invalid_argument', argument: 'fields' },
    };
  }

  const available = Object.keys(payload as Record<string, unknown>);
  const unknown = asked.filter((f) => !available.includes(f));
  if (unknown.length > 0) {
    return {
      ok: false,
      message: `no field named ${unknown.map((f) => JSON.stringify(f)).join(' or ')} on this result. It returns: ${available.join(', ')}.`,
      detail: { code: 'invalid_argument', argument: 'fields', available },
    };
  }

  // `keep` is the TOOL's own list, declared in the catalogue. It is not a
  // second global: a handle that matters on a write tool is meaningless on a
  // report tool, and one list that means different things per tool is exactly
  // what this arrangement removes. Filtered by `available` because a declared
  // key the payload does not carry adds nothing — the parity test fails
  // separately on a declaration that has rotted.
  const kept = new Set([...asked, ...ALWAYS_KEPT, ...keep].filter((k) => available.includes(k)));
  const value: Record<string, unknown> = {};
  // Source order, not the caller's: a payload whose key order moves with the
  // request is one no diff can be taken against.
  for (const key of available) {
    if (kept.has(key)) value[key] = (payload as Record<string, unknown>)[key];
  }
  return { ok: true, value };
}

/**
 * The count, and the ceiling.
 *
 * Returns the payload and its size (`tokens`, recorded for `cvl_usage` since
 * D31 moved it out of the answer), or a steering refusal naming
 * the arguments that would make the answer smaller. `narrowWith` comes off the
 * tool, so a tool that can return a lot declares how to ask for less in the
 * catalogue, beside everything else about it.
 *
 * OVER-BUDGET IS A REFUSAL, NOT A TRUNCATION, and that is the whole design: a
 * cut-short answer reads exactly like a complete one, and a model that
 * summarises half a list while believing it saw all of it produces a confident
 * wrong conclusion nobody can trace.
 */
export function withinBudget(
  tool: Pick<McpTool, 'name' | 'narrowWith' | 'keepFields' | 'alternate'>,
  payload: unknown,
  ceiling: number = RESPONSE_TOKEN_CEILING,
): Shaped {
  const tokens = estimateTokens(payload);
  if (tokens > ceiling) {
    return {
      ok: false,
      ...ceilingRefusal({
        tokens,
        payload,
        ceiling,
        narrowWith: tool.narrowWith,
        pinned: [...ALWAYS_KEPT, ...(tool.keepFields ?? [])],
        alternate: tool.alternate,
        estimate: estimateTokens,
      }),
    };
  }
  return { ok: true, value: payload, tokens };
}
