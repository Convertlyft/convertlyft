/**
 * THE SERVER HOLDS WINDOW HANDLES AND IDS; THE MODEL NEVER COPIES THEM (R3-18; CVL-646, Ask S3).
 *
 * Round 2 measured models mangling long ids: a window handle miscopied three times, so the next read named a window
 * nobody asked for. So a long id never reaches the model:
 *   - A WINDOW HANDLE (a tool's `window.handle`) is kept here. `window_handle` is taken out of every tool schema the
 *     model is shown, and the server puts the turn's handle into a call that names no window of its own (no from/to),
 *     so a chain of reads keeps reading one window, as cvl_kpi's own description asks.
 *   - ANY OTHER LONG ID in a result (an `id`, `*_id`, fingerprint, token or handle of twelve characters or more) is
 *     shown as a short reference, `ref1`, `ref2` … The model passes the reference back as an argument and the server
 *     swaps the real id in before the call leaves. A reference this turn never handed out is refused, never guessed.
 *
 * The state is plain JSON, carried from step to step on ask_steps.input like the rest of the loop.
 */

export interface HeldState {
  /** The turn's window handle, once a tool returned one. */
  window: string | null;
  /** ref name → the real id. */
  refs: Record<string, string>;
}

export const emptyHeld = (): HeldState => ({ window: null, refs: {} });

// Plurals too (review r2 #4): `session_ids: […]` and a bare `ids` hold ids like their singular.
const ID_KEY = /(^|_)(id|uuid|fingerprint|handle|token|session|replay)s?$/i;
const MIN_HELD = 12;
const REF = /^ref\d+$/;
const LABEL_KEYS = ['name', 'title', 'label', 'path', 'url', 'page', 'message'];

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Hold the long ids of one result: keeps its window handle, gives every long id a ref, and returns a line per NEW ref
 * naming the row it came from (what the model is shown in place of the id). Updates `held` in place.
 */
export function holdIds(payload: unknown, held: HeldState): string[] {
  const refLines: string[] = [];
  const byValue = new Map(Object.entries(held.refs).map(([k, v]) => [v, k]));
  const refFor = (value: string, row: Row): string => {
    const known = byValue.get(value);
    if (known) return known;
    const name = `ref${Object.keys(held.refs).length + 1}`;
    held.refs[name] = value;
    byValue.set(value, name);
    const label = LABEL_KEYS.map((k) => row[k]).find((v): v is string => typeof v === 'string' && v.trim() !== '');
    refLines.push(label ? `${name}: ${label.slice(0, 120)}` : name);
    return name;
  };
  const walk = (value: unknown, key: string | null, parent: Row | null): void => {
    // An array's items carry the key they sit under (`session_ids: […]` → each is held), and the row around them.
    if (Array.isArray(value)) return value.forEach((v) => walk(v, key, parent));
    if (isRow(value)) {
      for (const [k, v] of Object.entries(value)) {
        if (k === 'window' && isRow(v) && typeof v.handle === 'string') {
          held.window = v.handle;
          continue;
        }
        walk(v, k, value);
      }
      return;
    }
    if (typeof value === 'string' && key && ID_KEY.test(key) && value.length >= MIN_HELD) refFor(value, parent ?? {});
  };
  walk(payload, null, null);
  return refLines;
}

/** A tool's JSON schema as the model sees it: no `window_handle` (the server supplies it). `all_time` stays (CVL-863 C2,
 *  review of #2442 R1): it is how "ever" or "since install" is asked, and resolveArgs never adds the held handle beside it. */
export function withoutHeldParams(schema: Record<string, unknown>): Record<string, unknown> {
  const props = isRow(schema.properties) ? { ...schema.properties } : null;
  if (!props || !('window_handle' in props)) return schema;
  delete props.window_handle;
  const required = Array.isArray(schema.required) ? schema.required.filter((r) => r !== 'window_handle') : schema.required;
  return { ...schema, properties: props, ...(required ? { required } : {}) };
}

/**
 * The arguments a call leaves with: every `refN` swapped for the id it stands for, and the turn's window handle added
 * to a tool that takes one when the model named no window of its own. The call is refused (with the reason) rather than
 * reaching the door with a made-up id when it carries a ref this turn never handed out, or a long id written out under
 * an id key (invented, or copied from a page): the model only ever has refs.
 */
export function resolveArgs(
  args: Record<string, unknown>,
  held: HeldState,
  schema: Record<string, unknown>,
): { args: Record<string, unknown>; refused: string | null } {
  let refused: string | null = null;
  const swap = (value: unknown, key: string | null): unknown => {
    if (Array.isArray(value)) return value.map((v) => swap(v, key));
    if (isRow(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, swap(v, k)]));
    if (typeof value === 'string' && REF.test(value.trim())) {
      const real = held.refs[value.trim()];
      if (real === undefined) refused ??= `${value.trim()} is not something this conversation has read`;
      return real ?? value;
    }
    // window_handle is dropped below whatever it holds, so it is not refused here.
    if (typeof value === 'string' && key && key !== 'window_handle' && ID_KEY.test(key) && value.length >= MIN_HELD) {
      refused ??= `${key} must be a reference this conversation read (such as ref1), never an id written out`;
    }
    return value;
  };
  const out = swap(args, null) as Record<string, unknown>;
  // A handle the model wrote itself is never trusted: only the server's goes on the wire.
  delete out.window_handle;
  const takesWindow = isRow(schema.properties) && 'window_handle' in schema.properties;
  // CVL-863 C2 (review of #2442 R1): all_time names its own window, as from/to do; the door refuses a handle beside it.
  if (takesWindow && held.window && out.from === undefined && out.to === undefined && out.all_time !== true) out.window_handle = held.window;
  return { args: out, refused };
}
