import type { McpTool } from './registry';
import { ceilingRefusal } from '../../../../packages/tools/src/budget-refusal';

/**
 * CVL-183 / S12 — response discipline: what the caller asked for, what it
 * cost, and a refusal it can act on when the answer is too big to send.
 *
 * THREE THINGS, ONE PLACE. Field selection, the size count and the ceiling all
 * live here and are applied at the single point in `transport.ts` where every
 * tool result passes through — the same reason `mirrors` lives in the registry
 * and next-hints attach in `callTool`: a tool cannot ship without them by
 * forgetting.
 *
 * WHY `fields: []` AND NOT `response_format: concise | detailed`. The design
 * record (CVL-171, item G) records both reviewers finding the same thing
 * independently: `concise` omits the ids the NEXT call needs, so a model sends
 * `detailed` on call one forever and the saving never happens. Naming fields
 * lets the caller keep the two keys it will use and drop the eight it will not.
 *
 * WHY THE CEILING REFUSES INSTEAD OF TRUNCATING. A truncated payload is a
 * payload a model will reason over and report from, and it has no way to know
 * a row is missing. The refusal names the arguments that would narrow the
 * query, which is prompt-engineering surface rather than an apology.
 */

/**
 * The ceiling a single tool response may not exceed.
 *
 * 25k is the order the design record picked, from what Claude Code allows its
 * own tools. It is an engineering default, not a promise to a customer, and it
 * is one number rather than a per-tool table because a caller planning a chain
 * needs to know the worst case without reading nine of them.
 */
export const RESPONSE_TOKEN_CEILING = 25_000;

/**
 * Bytes per token, for the estimate below.
 *
 * THIS IS AN ESTIMATE AND THE PAYLOAD SAYS SO by carrying the number rather
 * than a promise about it. Four characters per token is the ratio Anthropic
 * publishes for English prose; JSON is denser in punctuation, so the estimate
 * runs slightly low on deeply nested objects and slightly high on long strings.
 * `TOKEN_ESTIMATE_TOLERANCE` is what the test holds it to, and it is stated
 * here rather than discovered by a caller.
 */
export const BYTES_PER_TOKEN = 4;

/** How far `tokens_used` may sit from a real tokenizer's count. Stated, and
 *  asserted in `372` against the payloads the shipped tools actually return. */
export const TOKEN_ESTIMATE_TOLERANCE = 0.25;

/**
 * The size of a payload, in tokens, as this server counts them.
 *
 * IT COUNTS THE PRETTY-PRINTED FORM, which is what `textContent` puts on the
 * wire — the transport indents deliberately, because the consumer is a
 * language model and not a parser. Counting the compact form would understate
 * what the caller actually pays by roughly a third on a nested payload, and a
 * cost figure that is cheaper than the bill is worse than none.
 *
 * ONE PASS (Agent Surface S11, D31). The count used to be written INTO the
 * payload as `tokens_used`, so it sized the object twice to include its own
 * digits. It now travels beside the answer to `cvl_usage` instead, so the
 * answer it measures is exactly the one on the wire.
 */
export function estimateTokens(payload: unknown): number {
  const bare = JSON.stringify(payload ?? null, null, 2)?.length ?? 0;
  return Math.ceil(bare / BYTES_PER_TOKEN);
}

/**
 * The full `fields` guide, sent ONCE: in the server instructions and in the
 * OpenAPI document (backlog item 8). It used to ride on every tool's schema,
 * 433-600 characters times every tool in the list.
 *
 * CVL-193's lesson stays in it: asked for KPIs, models sent metric names
 * (`fields:["revenue"]`) where this argument selects the result's ENVELOPE
 * keys (`kpis`, `window`). So it says which mistake it is.
 */
export const FIELDS_GUIDE =
  '`fields` (every tool): the result’s own top-level keys to keep; the rest are left out, `next` included. These are ENVELOPE keys, not metric names: on cvl_kpi the figures live inside `kpis`, so `fields:["revenue"]` is refused and `fields:["kpis"]` is not. If you do not know a result’s keys, omit `fields` on the first call and read them off the answer. An unknown name is refused, and the refusal lists every key. `evidence`, `receipt_id` and `window` are always kept. An answer over 25,000 tokens is refused, not cut short, and the refusal gives each key’s size.';

/** The one line each schema carries; the guide above is the full text. */
export const FIELDS_ARGUMENT_LINE = 'Top-level keys to keep, e.g. ["kpis"]: envelope keys, not metric names.';

/** The `fields` argument, advertised on every tool's schema by the transport.
 *  One declaration, because one place implements it. */
export function withFieldsArgument<T extends { type: 'object'; properties: Record<string, unknown> }>(schema: T): T {
  return {
    ...schema,
    properties: {
      ...schema.properties,
      fields: { type: 'array', items: { type: 'string' }, description: FIELDS_ARGUMENT_LINE },
    },
  };
}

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
 * receipt cannot be checked by cvl_check_claim, and one narrowed away from its
 * window is a number about no stated period. Nothing else is pinned (item 2):
 * `next` is attached BEFORE selection, so it is selectable like any key.
 */
export const ALWAYS_KEPT = ['evidence', 'receipt_id', 'window'] as const;

/**
 * Narrow a payload to the fields the caller named.
 *
 * TOP-LEVEL KEYS ONLY. A path syntax (`quota.minute.remaining`) is a query
 * language, and a query language is a thing to maintain, document and defend
 * against; the design asks for "name exactly what it wants", and the payloads
 * here are one level of keys over their own objects.
 *
 * An unknown name is a REFUSAL, not a silent omission. A model that misspells
 * a field and gets a smaller payload back learns nothing; one that is told
 * which fields exist sends a correct second call.
 */
export function selectFields(payload: unknown, fields: unknown, keep: readonly string[] = []): Shaped {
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
  // Backlog #112: `next` is attached after selection, so the caller sees it on
  // the answer; naming it is not an unknown field, and a refusal lists it.
  const nameable = available.includes('next') ? available : [...available, 'next'];
  const unknown = asked.filter((f) => !nameable.includes(f));
  if (unknown.length > 0) {
    return {
      ok: false,
      message: `no field named ${unknown.map((f) => JSON.stringify(f)).join(' or ')} on this result. It returns: ${nameable.join(', ')}.`,
      detail: { code: 'invalid_argument', argument: 'fields', available: nameable },
    };
  }

  // CVL-294 — `keep` is the tool's own list, declared in the registry. It is
  // NOT a second global: `proposal_id` is meaningless on `cvl_kpi`, and one
  // list that means different things per tool is the thing this codebase keeps
  // removing. Filtered by `available` for the same reason `ALWAYS_KEPT` is —
  // a declared key the payload does not carry adds nothing, and `371` fails
  // separately on a declaration that has rotted.
  const kept = new Set([...asked, ...ALWAYS_KEPT, ...keep].filter((k) => available.includes(k)));
  const value: Record<string, unknown> = {};
  // Source order, not the caller's: a payload whose key order moves with the
  // request is one no diff can be taken against.
  for (const key of available) if (kept.has(key)) value[key] = (payload as Record<string, unknown>)[key];
  return { ok: true, value };
}

/**
 * The count, and the ceiling.
 *
 * Returns the payload and its size (`tokens`, which the doors record for
 * `cvl_usage` — D31 moved it out of the answer), or a steering refusal naming
 * the arguments that would make the answer smaller. `narrowWith` comes off the
 * tool, so a tool that can return a lot declares how to ask for less, in the
 * registry, beside everything else about it.
 */
export function withinBudget(
  tool: Pick<McpTool, 'name' | 'narrowWith' | 'keepFields' | 'alternate'>,
  payload: unknown,
  ceiling: number = RESPONSE_TOKEN_CEILING,
): Shaped {
  const tokens = estimateTokens(payload);
  if (tokens > ceiling) {
    // Backlog item 6: each key's size, the smallest `fields` can reach, and
    // the alternate tool when one is declared.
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
