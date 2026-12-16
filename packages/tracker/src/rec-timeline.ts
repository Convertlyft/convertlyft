/**
 * E6 (SPEED-SCALE-BUILD) — the timeline of a /rec.js recording, as the player
 * shows it: pages laid end to end, the moments worth jumping to, and the idle
 * stretches the player skips. Pure: decoded events in, numbers out, so every
 * marker the owner sees is counted from the recording and tested here.
 *
 * Event numbers are the recorder's (`clarity-js` types/data.ts `Event`).
 */

export const EV = {
  Discover: 5,
  Mutation: 6,
  Click: 9,
  Scroll: 10,
  Resize: 11,
  MouseMove: 12,
  DoubleClick: 16,
  TouchStart: 17,
  TouchEnd: 18,
  TouchMove: 19,
  Selection: 21,
  Input: 27,
  Visibility: 28,
  ScriptError: 31,
  Submit: 39,
  Change: 42,
  Custom: 24,
} as const;

export interface DecodedEvent {
  time: number;
  event: number;
  data?: Record<string, unknown>;
}

export interface PageInput {
  /** The page's address as the recorder scrubbed it. */
  url: string;
  /** Every decoded event of the page, any order. */
  events: DecodedEvent[];
  /** CVL-473: where the page's last upload ends on its own clock; an event stamped later is not this page's. */
  end?: number;
}

/**
 * CVL-473: a page of the recording from its decoded uploads (upload order) and merged events. Its address is the
 * FIRST upload's: the one sent as the visitor leaves already carries the next page's address. It ends where its
 * last upload ends: a new page's first Baseline is stamped on the previous page's clock.
 */
export function pageOf(uploads: Array<{ envelope?: { url?: unknown; start?: unknown; duration?: unknown } }>, events: DecodedEvent[]): PageInput {
  const ends = uploads.map((u) => num(u.envelope?.start) + num(u.envelope?.duration)).filter((t) => t > 0);
  return { url: String(uploads[0]?.envelope?.url ?? ''), events, ...(ends.length ? { end: Math.max(...ends) } : {}) };
}

export type MarkerKind = 'click' | 'rage' | 'dead' | 'error' | 'page' | 'input' | 'skipped';

export interface Marker {
  /** Milliseconds from the start of the whole recording. */
  t: number;
  kind: MarkerKind;
  label: string;
}

export interface Timeline {
  /** Each page's start on the whole recording's clock, and its length. */
  pages: Array<{ start: number; duration: number; url: string }>;
  duration: number;
  markers: Marker[];
  /** Idle stretches (no interaction, no change) the player jumps over. */
  gaps: Array<{ from: number; to: number }>;
}

/** Three clicks inside this window and radius are a rage click (the main tag's own rule). */
export const RAGE_WINDOW_MS = 1000;
export const RAGE_RADIUS_PX = 30;
/** A click with no change (mutation, scroll, selection, visibility) this soon after is dead. */
export const DEAD_AFTER_MS = 3000;
/** Quiet longer than this is skipped, keeping a short lead-in before what comes next. */
export const IDLE_GAP_MS = 3000;
export const IDLE_LEAD_IN_MS = 500;

const ACTIVITY = new Set<number>([EV.Mutation, EV.Click, EV.Scroll, EV.Resize, EV.MouseMove, EV.DoubleClick, EV.TouchStart, EV.TouchEnd, EV.TouchMove, EV.Selection, EV.Input, EV.Visibility, EV.Submit, EV.Change, EV.ScriptError]);
const RESPONSE = new Set<number>([EV.Mutation, EV.Scroll, EV.Selection, EV.Visibility]);

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
const str = (v: unknown, max = 80): string => (typeof v === 'string' ? v.slice(0, max) : '');

function clickLabel(data: Record<string, unknown> | undefined): string {
  const text = str(data?.text, 40).trim();
  return text ? `Clicked “${text}”` : 'Clicked';
}

/** Build the whole recording's timeline from its pages, in the order they happened. */
export function buildTimeline(pages: PageInput[]): Timeline {
  const out: Timeline = { pages: [], duration: 0, markers: [], gaps: [] };
  let offset = 0;
  for (const [i, page] of pages.entries()) {
    const events = page.events.filter((e) => page.end === undefined || e.time <= page.end).sort((a, b) => a.time - b.time);
    const duration = events.length ? Math.max(0, events[events.length - 1]!.time) : 0;
    out.pages.push({ start: offset, duration, url: page.url });
    // CVL-462 D31: the recorder's one marker on the page after a skipped one: how many seconds, never where. It goes
    // on the rail before "Went to", which is the order it happened in.
    const skip = events.find((e) => e.event === EV.Custom && e.data?.key === 'cvl_skipped' && /^\d{1,6}$/.test(str(e.data.value)));
    if (skip) out.markers.push({ t: offset, kind: 'skipped', label: `Skipped page · ${str(skip.data!.value)} s` });
    out.markers.push({ t: offset, kind: 'page', label: i === 0 ? `Landed on ${page.url}` : `Went to ${page.url}` });

    const clicks = events.filter((e) => e.event === EV.Click);
    for (const [j, c] of clicks.entries()) {
      const burst = clicks.filter(
        (o) => Math.abs(o.time - c.time) <= RAGE_WINDOW_MS &&
          Math.hypot(num(o.data?.x) - num(c.data?.x), num(o.data?.y) - num(c.data?.y)) <= RAGE_RADIUS_PX,
      );
      // One rage marker per burst: on its first click.
      const firstOfBurst = burst.length >= 3 && clicks.slice(0, j).every((o) => !burst.includes(o));
      const answered = events.some((e) => RESPONSE.has(e.event) && e.time > c.time && e.time <= c.time + DEAD_AFTER_MS);
      if (firstOfBurst) out.markers.push({ t: offset + c.time, kind: 'rage', label: `Rage click: ${burst.length} clicks in a second` });
      else if (burst.length < 3 && !answered) out.markers.push({ t: offset + c.time, kind: 'dead', label: `${clickLabel(c.data)}, nothing happened` });
      else if (burst.length < 3) out.markers.push({ t: offset + c.time, kind: 'click', label: clickLabel(c.data) });
    }
    for (const e of events) {
      if (e.event === EV.ScriptError) out.markers.push({ t: offset + e.time, kind: 'error', label: `Error: ${str(e.data?.message) || 'a script failed'}` });
      // What was typed never leaves the page; the rail says a field was used.
      if (e.event === EV.Input) out.markers.push({ t: offset + e.time, kind: 'input', label: 'Typed in a field (masked)' });
    }

    const active = events.filter((e) => ACTIVITY.has(e.event)).map((e) => e.time);
    let last = 0;
    for (const t of active) {
      if (t - last > IDLE_GAP_MS) out.gaps.push({ from: offset + last, to: offset + t - IDLE_LEAD_IN_MS });
      last = Math.max(last, t);
    }
    offset += duration;
  }
  out.duration = offset;
  out.markers.sort((a, b) => a.t - b.t);
  // Consecutive inputs into one field are one moment on the rail.
  out.markers = out.markers.filter((m, i, all) => !(m.kind === 'input' && all[i - 1]?.kind === 'input' && m.t - all[i - 1]!.t < 2000));
  return out;
}

/** Where playback continues from `t` with idle skipping on: past any gap it is inside. */
export function skipIdle(t: number, gaps: Timeline['gaps']): number {
  for (const g of gaps) if (t >= g.from && t < g.to) return g.to;
  return t;
}
