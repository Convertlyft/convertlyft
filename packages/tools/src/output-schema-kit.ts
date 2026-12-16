/**
 * Agent Surface S1 (D9, P10) — the few constructors every `outputSchema` in
 * this repo is written with, so the declarations read as shapes rather than
 * as JSON Schema boilerplate.
 *
 * THE SUBSET IS DELIBERATE: `type`, `properties`, `required`, `items`, `enum`,
 * `description`. Nothing here depends on a JSON Schema library, the S1 suite
 * validates live answers with a checker for exactly this subset, and it fails
 * a declaration that reaches for a keyword the checker would ignore.
 *
 * `required` names ONLY what the code always returns. A key a tool adds on one
 * branch — a `limit` sentence when nothing was recorded, a `receipt_id` when
 * the receipt was written — is described and left optional.
 */

export interface ToolOutputSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, unknown>>;
  readonly required?: readonly string[];
}

type Schema = Record<string, unknown>;
type JsonType = 'string' | 'integer' | 'number' | 'boolean' | 'object' | 'array' | 'null';

export const str: Schema = { type: 'string' };
export const int: Schema = { type: 'integer' };
export const num: Schema = { type: 'number' };
export const bool: Schema = { type: 'boolean' };
export const anyObj: Schema = { type: 'object' };
export const anyArr: Schema = { type: 'array' };

/** One of several JSON types — `t('string', 'null')`. */
export const t = (...types: JsonType[]): Schema => ({ type: types.length === 1 ? types[0] : types });

export const arr = (items: Schema): Schema => ({ type: 'array', items });

export const oneOf = (...values: string[]): Schema => ({ type: 'string', enum: values });

export const obj = (properties: Record<string, Schema>, required: readonly string[] = []): Schema => ({
  type: 'object',
  properties,
  ...(required.length > 0 ? { required } : {}),
});

/** A tool's top-level result. `evidence` is described by the caller, since its class is the tool's own. */
export const result = (properties: Record<string, Schema>, required: readonly string[]): ToolOutputSchema => ({
  type: 'object',
  properties,
  required,
});

/** The evidence class a tool states with its result. */
export const evidence = (...classes: Array<'measured' | 'indexed' | 'modelled'>): Schema => ({
  ...oneOf(...classes),
  description: 'Where the figures came from (measured, indexed or modelled): counted, read from stored rows, or estimated.',
});

/** A sentence naming what the answer cannot show — present only when it applies. */
export const limitNote: Schema = { type: 'string', description: 'What this answer cannot show, when something applies.' };

/** A `{from, to}` window of plain YYYY-MM-DD dates (`readWindow`), and the zone those days are in. */
export const dateWindow: Schema = obj(
  { from: str, to: str, time_zone: { type: 'string', description: 'The zone the days are counted in. The site’s report timezone, the same on every tool that takes plain dates.' } },
  ['from', 'to'],
);
