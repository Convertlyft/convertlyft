import type { ReplayEvent } from './replay-frames';

/**
 * THE READ BOUNDARY — turning stored chunks into events this player will walk.
 *
 * Split out of `replay-frames.ts` in CVL-317, which went over the 500-line
 * ceiling while the visual path was being fixed. Validation is a genuinely
 * separate job from reconstruction: everything here decides what to believe,
 * and everything left there assumes that has already been decided.
 */

/**
 * WHY EVERY FIELD IS CHECKED, not just `at` and `k`.
 *
 * A chunk payload is not our own data. `POST /api/replay/ingest` answers CORS
 * `*`, is gated by the workspace PUBLIC key — printed in the tracker snippet on
 * every page of the customer's site — and stores `JSON.stringify(body.events)`
 * verbatim, deliberately, so there is no server-side masking step that could
 * drift from the client's. Everything downstream of here then treats the result
 * as its own serializer's output: `frameAt` assigns `scroll_y` and click
 * coordinates straight through, `applyPatches` writes `op.v` into a node under
 * a key it takes from `op.n`, and the player indexes into `c`, `class` and `v`.
 *
 * The existing no-markup guarantee is intact and is not what this is about:
 * there is no `innerHTML`, `dangerouslySetInnerHTML`, `eval` or `new Function`
 * anywhere in `apps/web`, tag names are printed as escaped text, and style
 * values are arithmetic-coerced. The gap was the adjacent claim — that a
 * recording cannot take the reader down. `class: 5` reaches `.trim()`,
 * `c: "x"` reaches `.map()`, `v: {}` becomes a React child, `ops: {}` is not
 * iterable; each throws during render, and because the row is STORED and the
 * newest recording is the one the page opens by default, it throws again on
 * every visit until someone deletes the row by hand.
 *
 * So the question this answers is not "is this HTML" but "is this the shape my
 * own serializer emits". The shapes below are read off `serializeNode`,
 * `snapshot` and `onMutations` in `packages/tracker/src/replay.ts`; anything
 * else is dropped as an event, which is the behaviour the recording already
 * has for an unparseable chunk.
 */

/** `serializeNode`'s own depth ceiling, so validation cannot recurse past it. */
const MAX_NODE_DEPTH = 24;
/** `onMutations` patches only the attributes its serializers carry — an
 *  arbitrary attribute could carry page content the recorder never agreed to
 *  send. Visual recordings add `style`, which their serializer carries. */
const PATCHABLE_ATTRS = new Set(['id', 'class', 'style']);

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const optStr = (v: unknown): boolean => v === undefined || typeof v === 'string';
const optNum = (v: unknown): boolean => v === undefined || isNum(v);
const optBool = (v: unknown): boolean => v === undefined || typeof v === 'boolean';

/**
 * Cosmetic attributes: dropped when they are the wrong type, never rejected.
 *
 * The difference matters because of one real page. `<form>` exposes its named
 * controls as its own properties, so a form containing `<input name="id">` —
 * which is every Shopify add-to-cart form — answers `el.id` with that INPUT
 * instead of a string, and the old recorder wrote it straight out, where JSON
 * turned it into `{}`. Rejecting the node then rejected the whole `full`
 * event, so the recording had no baseline and the player drew nothing.
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 *
 * The recorder no longer emits this. These recordings are already stored, so
 * the reader has to be able to read them, and the strictness that was
 * protecting the player costs nothing when it removes the attribute instead of
 * the page: what the builder sees is still only ever a string. Structure is a
 * different matter and stays strict below — a `c` that is not an array or a
 * `t` that is not a node kind is a tree this player cannot walk at all.
 */
const SCRUBBABLE = ['tag', 'id', 'class', 'input_type', 'style', 'src'] as const;

/** What an element name may look like. Exported for the builder's own guard. */
export const TAG_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/i;

function isNode(value: unknown, depth = 0): boolean {
  if (depth > MAX_NODE_DEPTH) return false;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const n = value as Record<string, unknown>;
  if (!isNum(n.i)) return false;
  if (n.t !== 'el' && n.t !== 'text') return false;
  // A text node's `v` is its CONTENT, not decoration: a text node without it
  // is not a node with a missing attribute, it is nothing at all. So `v` stays
  // strict and takes the event with it, the way it always did.
  if (!optStr(n.v)) return false;
  // In place, on the caller's freshly parsed copy — see SCRUBBABLE.
  for (const key of SCRUBBABLE) if (!optStr(n[key])) delete n[key];
  // A tag is a NAME. Anything else (`iframe src=…`, `div><script>`) would get
  // past an exact-match ban list and be emitted as markup: it becomes a div.
  if (typeof n.tag === 'string') n.tag = TAG_NAME_RE.test(n.tag) ? n.tag.toLowerCase() : 'div';
  if (!optNum(n.w) || !optNum(n.h) || !optNum(n.value_len)) return false;
  if (!optBool(n.skipped) || !optBool(n.masked_media)) return false;
  if (n.c === undefined) return true;
  return Array.isArray(n.c) && n.c.every((kid) => isNode(kid, depth + 1));
}

function isOp(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const op = value as Record<string, unknown>;
  switch (op.op) {
    case 'attr':
      // Same scrub as the tree walk: a clobbered `id` reaches later frames as
      // an attr op too, and one unusable value must not cost the whole
      // mutation. `null` already means "attribute removed", which is exactly
      // what an unreadable value should become.
      if (isNum(op.i) && typeof op.n === 'string' && PATCHABLE_ATTRS.has(op.n) && op.v !== null && typeof op.v !== 'string') {
        op.v = null;
      }
      return isNum(op.i) && typeof op.n === 'string' && PATCHABLE_ATTRS.has(op.n) && (op.v === null || typeof op.v === 'string');
    case 'text':
      return isNum(op.i) && typeof op.v === 'string';
    case 'add':
      return isNum(op.p) && (op.b === null || isNum(op.b)) && isNode(op.n);
    case 'del':
      return isNum(op.p) && isNum(op.i);
    default:
      return false;
  }
}

/** A stylesheet set as the visual recorder emits it: an array of rule text. */
const isCss = (v: unknown): boolean =>
  v === undefined || (Array.isArray(v) && v.every((s) => typeof s === 'string'));

/**
 * Stylesheet URLs, filtered rather than rejected.
 *
 * The rest of this file validates a shape and throws the event away when it is
 * wrong, because a malformed frame cannot be partly replayed. A URL list is
 * different: one bad entry among twenty is not a reason to render the page
 * unstyled, and the entry itself is the thing that has to be safe. So this
 * KEEPS the http(s) URLs and silently drops everything else — the only kind of
 * string that reaches the builder is one a browser can load as a subresource.
 */
export const cssLinks = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && /^https?:\/\//.test(s)) : [];

/** The input event's optional field rect: four finite numbers, nothing else. */
const isRect = (v: unknown): boolean =>
  v === undefined || (Array.isArray(v) && v.length === 4 && v.every(isNum));

/** True only for the shapes `packages/tracker/src/replay.ts` actually pushes. */
function isEvent(ev: Record<string, unknown>): boolean {
  switch (ev.k) {
    case 'full':
      return (
        optStr(ev.url) &&
        optStr(ev.origin) &&
        optNum(ev.w) &&
        optNum(ev.h) &&
        optNum(ev.scroll_y) &&
        optNum(ev.css_blocked) &&
        isCss(ev.css) &&
        (ev.css_links === undefined || Array.isArray(ev.css_links)) &&
        (ev.dom === null || isNode(ev.dom))
      );
    case 'mut':
      return (
        Array.isArray(ev.ops) &&
        ev.ops.every(isOp) &&
        isCss(ev.css) &&
        optNum(ev.css_blocked) &&
        (ev.css_links === undefined || Array.isArray(ev.css_links))
      );
    case 'scroll':
      return isNum(ev.y);
    case 'click':
      return (ev.i === null || isNum(ev.i)) && isNum(ev.x) && isNum(ev.y);
    case 'input':
      return isNum(ev.i) && optNum(ev.len) && isRect(ev.r);
    default:
      return false;
  }
}

/**
 * Chunks are stored as `JSON.stringify(events)` by the ingest lane, one row per
 * flush, ordered by `seq`. A single unparseable chunk must not lose the whole
 * recording — a truncated final chunk is the expected shape of a session that
 * ended mid-flush — so a bad row is skipped and the rest still plays. The same
 * rule holds one level down: a single malformed EVENT loses itself, not the
 * chunk it arrived in and not the recording it was posted into.
 */
export function parseChunks(chunks: Array<{ seq: number; payload: string }>): ReplayEvent[] {
  const out: ReplayEvent[] = [];
  for (const chunk of [...chunks].sort((a, b) => a.seq - b.seq)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(chunk.payload);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    for (const raw of parsed) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const ev = raw as Record<string, unknown>;
      if (typeof ev.at !== 'string') continue;
      if (isEvent(ev)) out.push(raw as ReplayEvent);
    }
  }
  return out;
}
