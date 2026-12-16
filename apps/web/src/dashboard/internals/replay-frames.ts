import { applyPatches } from '../../../../../packages/tracker/src/replay';
import { cssLinks, parseChunks } from './replay-parse';

// Re-exported so every caller keeps ONE import site for the reader, and the
// split stays an implementation detail rather than a migration.
export { parseChunks };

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
  /** Text nodes: masked as `▢<length>`, verbatim under `data-cvl-unmask`, or
   *  the real static copy in a visual recording. */
  v?: string;
  c?: ReplayNode[];
  skipped?: boolean;
  /** With `skipped`: a mask-toggle subtree over the recorder's size cap, not an excluded region. */
  truncated?: boolean;
  masked_media?: boolean;
  w?: number;
  h?: number;
  input_type?: string;
  value_len?: number;
  /** Visual recordings only: the element's inline style attribute. */
  style?: string;
  /** Visual recordings only: a media element's resolved URL. Never bytes. */
  src?: string;
}

export type ReplayEvent =
  | {
      at: string;
      k: 'full';
      url?: string;
      w?: number;
      h?: number;
      scroll_y?: number;
      dom: ReplayNode | null;
      /** Visual recordings: the page's readable stylesheets, cascade order. */
      css?: string[];
      /** Sheets the browser refused to expose (cross-origin) — honest count. */
      css_blocked?: number;
      /** URLs of stylesheets whose rules were unreadable. The player links
       * [removed when published: a note that named a real site or a private business detail] */
      css_links?: string[];
      /** Visual recordings: the page's origin, so captured CSS with relative
       *  url(...) references can be resolved against the site at playback. */
      origin?: string;
    }
  | {
      at: string;
      k: 'mut';
      ops: Array<Record<string, unknown>>;
      css?: string[];
      css_blocked?: number;
      css_links?: string[];
    }
  | { at: string; k: 'scroll'; y: number }
  | { at: string; k: 'click'; i: number | null; x: number; y: number }
  | { at: string; k: 'input'; i: number; len?: number; r?: [number, number, number, number] };

export interface ReplayTimeline {
  events: ReplayEvent[];
  /** Wall-clock of the first event; every `t_ms` below is relative to it. */
  start_ms: number;
  duration_ms: number;
  /** Offsets, one per event, parallel to `events`. */
  offsets: number[];
  viewport: { w: number; h: number } | null;
  /**
   * A visual recording carries its stylesheets on every `full` frame. The
   * player branches on this: visual recordings render in the sandboxed
   * iframe, everything else keeps the structural outline EXACTLY as it was.
   */
  visual: boolean;
}

/** The reconstructed state of the page at one instant. */
export interface ReplayFrame {
  tree: ReplayNode | null;
  url: string | null;
  scroll_y: number;
  /** Set only while a click is fresh, so the player can show it and let it fade. */
  cursor: { x: number; y: number; node: number | null; age_ms: number } | null;
  typing: { node: number; age_ms: number; rect?: [number, number, number, number] } | null;
  /** Visual recordings: the stylesheets in force at this instant (the last
   *  full frame's set, replaced whole by any style-touching mut since), plus
   *  the count the browser refused and the page origin for relative URLs. */
  css: string[] | null;
  css_blocked: number;
  /** Stylesheet URLs the player should link — vetted here, so the builder
   *  never has to decide whether a recorded string is a safe href. */
  css_links: string[];
  origin: string | null;
  /** Timestamp of the baseline full frame — the player's re-render key needs
   *  it: `patches_applied` resets at each baseline, so it cannot key alone. */
  baseline_at: string;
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
    return { events: [], start_ms: 0, duration_ms: 0, offsets: [], viewport: null, visual: false };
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
    // A store whose CSS is entirely CDN-served captures zero readable rules
    // and only URLs. That is still a visual recording — keying on `css` alone
    // would send exactly the sites that need this path back to the outline.
    visual: first != null && (Array.isArray(first.css) || Array.isArray(first.css_links)),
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
    return {
      tree: null,
      url: null,
      scroll_y: 0,
      cursor: null,
      typing: null,
      css: null,
      css_blocked: 0,
      css_links: [],
      origin: null,
      baseline_at: '',
      fills: new Map(),
      patches_applied: 0,
    };
  }

  const full = events[baseline] as Extract<ReplayEvent, { k: 'full' }>;
  const patches: Array<Record<string, unknown>> = [];
  let scrollY = typeof full.scroll_y === 'number' ? full.scroll_y : 0;
  let cursor: ReplayFrame['cursor'] = null;
  let typing: ReplayFrame['typing'] = null;
  const fills = new Map<number, number>();
  // The style set in force: the baseline's capture, replaced WHOLE whenever a
  // style-touching mut carries a fresh one (a stylesheet has no patch story).
  let css = Array.isArray(full.css) ? full.css : null;
  let cssBlocked = typeof full.css_blocked === 'number' ? full.css_blocked : 0;
  let links = cssLinks(full.css_links);

  for (let i = baseline + 1; i < events.length; i++) {
    const offset = offsets[i]!;
    if (offset > tMs) break;
    const ev = events[i]!;
    if (ev.k === 'mut') {
      patches.push({ ops: ev.ops });
      if (Array.isArray(ev.css)) {
        css = ev.css;
        cssBlocked = typeof ev.css_blocked === 'number' ? ev.css_blocked : 0;
        links = cssLinks(ev.css_links);
      }
    } else if (ev.k === 'scroll') scrollY = ev.y;
    else if (ev.k === 'click') cursor = { x: ev.x, y: ev.y, node: ev.i, age_ms: tMs - offset };
    else if (ev.k === 'input') {
      typing = { node: ev.i, age_ms: tMs - offset, ...(Array.isArray(ev.r) ? { rect: ev.r } : {}) };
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
    css,
    css_blocked: cssBlocked,
    css_links: links,
    origin: typeof full.origin === 'string' ? full.origin : null,
    baseline_at: full.at,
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

/** Depth-first lookup of a serialized node by the recorder's id. */
export function findNode(tree: ReplayNode | null, i: number): ReplayNode | null {
  if (!tree) return null;
  if (tree.i === i) return tree;
  for (const child of tree.c ?? []) {
    const hit = findNode(child, i);
    if (hit) return hit;
  }
  return null;
}

/**
 * The human name of a node: tag plus `#id`, or `.first-class` when there is no
 * id — `button#buy`, `a.cta`, bare `div`. Null for text nodes and tagless
 * shapes, so callers fall back to coordinates instead of printing garbage.
 */
export function nodeIdentity(node: ReplayNode | null): string | null {
  if (!node || node.t !== 'el' || !node.tag) return null;
  if (node.id) return `${node.tag}#${node.id}`;
  const first = (node.class ?? '').trim().split(/\s+/).filter(Boolean)[0];
  return first ? `${node.tag}.${first}` : node.tag;
}

/** Milestones worth jumping to, so a 4-minute recording is not a blind scrub. */
export function keyMoments(timeline: ReplayTimeline): Array<{ t_ms: number; label: string; kind: ReplayEvent['k'] }> {
  const out: Array<{ t_ms: number; label: string; kind: ReplayEvent['k'] }> = [];
  // Consecutive typing bursts collapse into one moment — a form being filled is
  // one thing to jump to, not thirty. Only another moment (page, click) breaks
  // the run; scrolls and mutations in between do not.
  let typing: { t_ms: number; n: number } | null = null;
  const flushTyping = (): void => {
    if (!typing) return;
    out.push({ t_ms: typing.t_ms, label: typing.n > 1 ? `Typing (${typing.n} bursts)` : 'Typing', kind: 'input' });
    typing = null;
  };
  timeline.events.forEach((ev, i) => {
    const t = timeline.offsets[i]!;
    if (ev.k === 'full') {
      flushTyping();
      out.push({ t_ms: t, label: ev.url ? `Page ${ev.url}` : 'Page load', kind: 'full' });
    } else if (ev.k === 'click') {
      flushTyping();
      // Name the node as the page had it AT the click — the tree at that
      // moment, not the first snapshot, since the target may have been added
      // by a later mutation. Coordinates only when identity is unresolvable.
      const node = ev.i == null ? null : findNode(frameAt(timeline, t).tree, ev.i);
      const identity = nodeIdentity(node);
      out.push({ t_ms: t, label: identity ? `Click ${identity}` : `Click (${ev.x}, ${ev.y})`, kind: 'click' });
    } else if (ev.k === 'input') {
      if (typing) typing.n += 1;
      else typing = { t_ms: t, n: 1 };
    }
  });
  flushTyping();
  return out;
}

/** A friction event lifted from the session timeline into the moments list. */
export interface FrictionMoment {
  t_ms: number;
  label: string;
  kind: 'friction';
  /** severity.js key: 'warn' (rage/dead — amber), 'broken' (an error the Errors
   *  room placed in the owner's own code — red) or 'info' (any other error). */
  tone: 'warn' | 'broken' | 'info';
  /** The events_v2 key behind it, so the player can offer the right next step
   *  — an exception leads to Errors, a rage click does not. */
  event_key: string;
  /** What actually broke, unabbreviated. The label truncates for the list; a
   *  message a person is meant to ACT on cannot arrive pre-shortened. */
  detail: string | null;
  /** An error's group in the Errors room (its fingerprint), so the player can
   *  open that error's own page. Absent for everything else. */
  issue?: string;
}

/**
 * How long after the gesture the tracker SENDS it. armDead() waits
 * DEAD_CLICK_MS (2,500 ms, packages/tracker/src/tracker.ts) for the page to
 * answer before it sends dead_click or dead_swipe, so the logged time is 2.5 s
 * after the click — late enough to fall past the end of a short recording and
 * be dropped (fix batch m3–4, Replays #5). live-sql.mjs mirrors the same delay
 * as DEAD_CLICK_EMIT_DELAY_MS. Rage clicks and errors are sent as they happen.
 */
const EMIT_DELAY_MS: Record<string, number> = { dead_click: 2_500, dead_swipe: 2_500 };

const FRICTION_KEYS: Record<string, { label: string; tone: FrictionMoment['tone'] }> = {
  rageclick: { label: 'Rage click', tone: 'warn' },
  dead_click: { label: 'Dead click', tone: 'warn' },
  dead_swipe: { label: 'Dead swipe', tone: 'warn' },
  exception: { label: 'Error', tone: 'broken' },
};

/* [removed when published: a note that named a real site or a private business detail] */
const DUBAI_OFFSET_MS = 4 * 3_600_000;
const MS_DAY = 86_400_000;
const CLOCK_RE = /^(\d{2}):(\d{2}):(\d{2})$/;

/**
 * Session-timeline friction events (`/session` rows: `{t: 'HH:MM:SS', key,
 * [removed when published: a note that named a real site or a private business detail]
 * scrubber. The replay's own events carry full UTC timestamps, so `startMs`
 * [removed when published: a note that named a real site or a private business detail]
 * seconds-of-day minus the replay start's. A negative offset is re-tried
 * across midnight (a session can span it); anything still outside
 * [0, durationMs] is dropped — a friction event the recording never saw has
 * no moment to jump to.
 */
export function frictionMoments(
  events: Array<{ t?: unknown; key?: unknown; detail?: unknown; own?: unknown; issue?: unknown }>,
  startMs: number,
  durationMs: number,
): FrictionMoment[] {
  if (!Number.isFinite(startMs) || !Number.isFinite(durationMs) || durationMs < 0) return [];
  const startOfDay = ((startMs + DUBAI_OFFSET_MS) % MS_DAY + MS_DAY) % MS_DAY;
  const out: FrictionMoment[] = [];
  for (const ev of events) {
    const named = typeof ev.key === 'string' ? FRICTION_KEYS[ev.key] : undefined;
    if (!named) continue;
    const m = typeof ev.t === 'string' ? CLOCK_RE.exec(ev.t) : null;
    if (!m) continue;
    // The moment of the gesture, not of the send (EMIT_DELAY_MS), kept on the clock.
    const sentOfDay = (Number(m[1]) * 3_600 + Number(m[2]) * 60 + Number(m[3])) * 1_000;
    const evOfDay = (sentOfDay - (EMIT_DELAY_MS[ev.key as string] ?? 0) + MS_DAY) % MS_DAY;
    let offset = evOfDay - startOfDay;
    // The clock is truncated to the second while startMs keeps milliseconds, so
    // an event in the replay's opening second can read up to 999ms early —
    // that is the start, not yesterday.
    if (offset < 0 && offset > -1_000) offset = 0;
    else if (offset < 0) offset += MS_DAY;
    if (offset > durationMs) continue;
    const raw = typeof ev.detail === 'string' && ev.detail.trim() ? ev.detail : null;
    const suffix = raw ? ` — ${raw.slice(0, 60)}` : '';
    // Red only for an error the Errors room placed in the owner's own code
    // (`own`, from /session); browser noise and the rest stay neutral (#9).
    const tone = ev.key === 'exception' && ev.own !== true ? 'info' : named.tone;
    out.push({
      t_ms: offset,
      label: `${named.label}${suffix}`,
      kind: 'friction',
      tone,
      event_key: ev.key as string,
      detail: raw,
      ...(typeof ev.issue === 'string' && ev.issue ? { issue: ev.issue } : {}),
    });
  }
  return out.sort((a, b) => a.t_ms - b.t_ms);
}
