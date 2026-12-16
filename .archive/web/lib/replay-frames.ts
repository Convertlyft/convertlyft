import { applyPatches } from '@convertlyft/tracker/replay';

/**
 * Turning stored chunks back into something a human can step through.
 *
 * WHAT THIS CAN AND CANNOT SHOW, stated up front because it decides the whole
 * design of the player: the recorder captures structure, not appearance. It
 * serializes tag, id, class, text LENGTH, input geometry and media geometry —
 * and no stylesheets at all (`packages/tracker/src/replay.ts`). So there is no
 * pixel-accurate replay to be had from this data and any UI implying otherwise
 * would be lying. What the data does support, exactly:
 *
 *   - the DOM as it stood at any moment in the session,
 *   - every click with its coordinates and the node it hit,
 *   - scroll position over time,
 *   - which field was being typed into and how full it was.
 *
 * That is a structural + interaction replay, and it is enough to answer the
 * questions a recording is opened for: what did they reach, what did they click,
 * where did the page change under them, where did they stop.
 *
 * `applyPatches` is imported from the recorder rather than reimplemented here.
 * Its own docblock explains why the emitter and its inverse live in one file;
 * writing a second reader would reintroduce exactly the divergence that comment
 * exists to prevent. `MAX_CHILDREN` clamping, sibling anchoring and the id
 * scheme therefore behave identically on playback and in the recorder's tests.
 */

/** A serialized DOM node, as the recorder's `serializeNode` emits it. */
export interface ReplayNode {
  i: number;
  t: 'el' | 'text';
  tag?: string;
  id?: string;
  class?: string;
  /** Text nodes: masked as `▢<length>`, or verbatim under `data-cvl-unmask`. */
  v?: string;
  c?: ReplayNode[];
  skipped?: boolean;
  masked_media?: boolean;
  w?: number;
  h?: number;
  input_type?: string;
  value_len?: number;
}

export type ReplayEvent =
  | { at: string; k: 'full'; url?: string; w?: number; h?: number; scroll_y?: number; dom: ReplayNode | null }
  | { at: string; k: 'mut'; ops: Array<Record<string, unknown>> }
  | { at: string; k: 'scroll'; y: number }
  | { at: string; k: 'click'; i: number | null; x: number; y: number }
  | { at: string; k: 'input'; i: number; len?: number };

export interface ReplayTimeline {
  events: ReplayEvent[];
  /** Wall-clock of the first event; every `t_ms` below is relative to it. */
  start_ms: number;
  duration_ms: number;
  /** Offsets, one per event, parallel to `events`. */
  offsets: number[];
  viewport: { w: number; h: number } | null;
}

/** The reconstructed state of the page at one instant. */
export interface ReplayFrame {
  tree: ReplayNode | null;
  url: string | null;
  scroll_y: number;
  /** Set only while a click is fresh, so the player can show it and let it fade. */
  cursor: { x: number; y: number; node: number | null; age_ms: number } | null;
  typing: { node: number; age_ms: number } | null;
  /**
   * How full each field was at this instant, by node id — the only live source
   * of that fact.
   *
   * It cannot come from the tree: `value_len` is written by `serializeNode`,
   * which runs on a full snapshot and on a childList add. Typing changes
   * `input.value`, a PROPERTY, and the observer's `attributeFilter` is
   * `['id','class']`, so no patch can ever move `value_len`. Reading it alone
   * showed a field somebody filled to 40 characters as `empty` for the whole
   * recording.
   *
   * Separate from `typing`, which is transient: the highlight fades after
   * `CURSOR_VISIBLE_MS`, the fill does not. It resets at each `full` frame,
   * where the snapshot's own `value_len` takes over again.
   */
  fills: Map<number, number>;
  /** How many patch events were folded in to reach this frame — a diagnostic. */
  patches_applied: number;
}

const CURSOR_VISIBLE_MS = 1_200;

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
/** `onMutations` patches structural attributes only — an arbitrary attribute
 *  could carry page content the recorder never agreed to send. */
const PATCHABLE_ATTRS = new Set(['id', 'class']);

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const optStr = (v: unknown): boolean => v === undefined || typeof v === 'string';
const optNum = (v: unknown): boolean => v === undefined || isNum(v);
const optBool = (v: unknown): boolean => v === undefined || typeof v === 'boolean';

function isNode(value: unknown, depth = 0): boolean {
  if (depth > MAX_NODE_DEPTH) return false;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const n = value as Record<string, unknown>;
  if (!isNum(n.i)) return false;
  if (n.t !== 'el' && n.t !== 'text') return false;
  if (!optStr(n.tag) || !optStr(n.id) || !optStr(n.class) || !optStr(n.v) || !optStr(n.input_type)) return false;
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

/** True only for the shapes `packages/tracker/src/replay.ts` actually pushes. */
function isEvent(ev: Record<string, unknown>): boolean {
  switch (ev.k) {
    case 'full':
      return optStr(ev.url) && optNum(ev.w) && optNum(ev.h) && optNum(ev.scroll_y) && (ev.dom === null || isNode(ev.dom));
    case 'mut':
      return Array.isArray(ev.ops) && ev.ops.every(isOp);
    case 'scroll':
      return isNum(ev.y);
    case 'click':
      return (ev.i === null || isNum(ev.i)) && isNum(ev.x) && isNum(ev.y);
    case 'input':
      return isNum(ev.i) && optNum(ev.len);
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

/**
 * Order by timestamp, not by arrival. Chunks arrive in `seq` order but the
 * beacon/fetch fallback means a later chunk can be persisted first; sorting on
 * `at` is what makes the scrubber monotonic. Ties keep their original order,
 * which matters for a `mut` emitted in the same millisecond as the `full` it
 * patches.
 */
export function buildTimeline(events: ReplayEvent[]): ReplayTimeline {
  const stamped = events
    .map((ev, index) => ({ ev, index, ms: Date.parse(ev.at) }))
    .filter((row) => Number.isFinite(row.ms))
    .sort((a, b) => (a.ms === b.ms ? a.index - b.index : a.ms - b.ms));

  if (stamped.length === 0) {
    return { events: [], start_ms: 0, duration_ms: 0, offsets: [], viewport: null };
  }

  const start = stamped[0]!.ms;
  const ordered = stamped.map((row) => row.ev);
  const first = ordered.find((ev): ev is Extract<ReplayEvent, { k: 'full' }> => ev.k === 'full');
  const viewport =
    first && typeof first.w === 'number' && typeof first.h === 'number' ? { w: first.w, h: first.h } : null;

  return {
    events: ordered,
    start_ms: start,
    duration_ms: stamped[stamped.length - 1]!.ms - start,
    offsets: stamped.map((row) => row.ms - start),
    viewport,
  };
}

/**
 * The page as it stood `t_ms` into the session.
 *
 * Rebuilt from the last `full` frame at or before `t_ms` plus every `mut` since
 * — never incrementally from the previous frame. Scrubbing backwards has to give
 * the same answer as scrubbing forwards, and an incremental player cannot
 * (patches are not invertible: `del` throws its subtree away).
 */
export function frameAt(timeline: ReplayTimeline, tMs: number): ReplayFrame {
  const { events, offsets } = timeline;

  let baseline = -1;
  for (let i = 0; i < events.length; i++) {
    if (offsets[i]! > tMs) break;
    if (events[i]!.k === 'full') baseline = i;
  }

  if (baseline === -1) {
    return { tree: null, url: null, scroll_y: 0, cursor: null, typing: null, fills: new Map(), patches_applied: 0 };
  }

  const full = events[baseline] as Extract<ReplayEvent, { k: 'full' }>;
  const patches: Array<Record<string, unknown>> = [];
  let scrollY = typeof full.scroll_y === 'number' ? full.scroll_y : 0;
  let cursor: ReplayFrame['cursor'] = null;
  let typing: ReplayFrame['typing'] = null;
  const fills = new Map<number, number>();

  for (let i = baseline + 1; i < events.length; i++) {
    const offset = offsets[i]!;
    if (offset > tMs) break;
    const ev = events[i]!;
    if (ev.k === 'mut') patches.push({ ops: ev.ops });
    else if (ev.k === 'scroll') scrollY = ev.y;
    else if (ev.k === 'click') cursor = { x: ev.x, y: ev.y, node: ev.i, age_ms: tMs - offset };
    else if (ev.k === 'input') {
      typing = { node: ev.i, age_ms: tMs - offset };
      // `len` is optional on the wire — a keystroke burst the recorder could
      // not measure says only WHICH field, so leave the previous fill alone
      // rather than claim a length nothing reported.
      if (typeof ev.len === 'number') fills.set(ev.i, ev.len);
    }
  }

  return {
    tree: applyPatches(full.dom as Record<string, unknown> | null, patches) as ReplayNode | null,
    url: typeof full.url === 'string' ? full.url : null,
    scroll_y: scrollY,
    cursor: cursor && cursor.age_ms <= CURSOR_VISIBLE_MS ? cursor : null,
    typing: typing && typing.age_ms <= CURSOR_VISIBLE_MS ? typing : null,
    fills,
    patches_applied: patches.length,
  };
}

/**
 * The masked-text convention, decoded. `serializeNode` emits `▢<n>` for masked
 * text and the raw string only under `data-cvl-unmask`, so the player has to be
 * able to tell "12 characters we deliberately did not keep" from "the literal
 * text the site chose to share".
 */
export function readText(value: string | undefined): { masked: boolean; length: number; text: string } {
  if (!value) return { masked: false, length: 0, text: '' };
  const match = /^▢(\d+)$/.exec(value);
  if (match) return { masked: true, length: Number(match[1]), text: '' };
  return { masked: false, length: value.length, text: value };
}

/** Milestones worth jumping to, so a 4-minute recording is not a blind scrub. */
export function keyMoments(timeline: ReplayTimeline): Array<{ t_ms: number; label: string; kind: ReplayEvent['k'] }> {
  const out: Array<{ t_ms: number; label: string; kind: ReplayEvent['k'] }> = [];
  timeline.events.forEach((ev, i) => {
    const t = timeline.offsets[i]!;
    if (ev.k === 'full') out.push({ t_ms: t, label: ev.url ? `Page ${ev.url}` : 'Page load', kind: 'full' });
    else if (ev.k === 'click') out.push({ t_ms: t, label: `Click (${ev.x}, ${ev.y})`, kind: 'click' });
    else if (ev.k === 'input') out.push({ t_ms: t, label: 'Typing', kind: 'input' });
  });
  return out;
}
