// E6 (SPEED-SCALE-BUILD) — what the new player shows around the sandboxed stage,
// as pure functions so every word and every jump is tested without a browser.
// The stage itself (/app/rec-player.html) reports the timeline it built from the
// recording (packages/tracker/src/rec-timeline.ts); nothing here counts events.

/** The speeds the player offers (the doc: 1/2/4/8×). */
export const REC_SPEEDS = [1, 2, 4, 8];

/** Opened from a reason, the player starts this long before the moment so the owner sees it coming. */
export const LEAD_MS = 3000;

/** A recording made by /rec.js — `/replay` answers `format: 'rec1'` with its uploads. */
export function isRecRecording(body) {
  return body?.format === 'rec1' || body?.meta?.format === 'rec1';
}

/**
 * CVL-473: whether a /rec.js recording holds the page itself: an upload whose playback (`p`) carries the Discover event
 * (5, clarity-js Event). A bot or a visit that left in its first upload sends none, and plays as a blank stage.
 */
export function recHasPage(uploads) {
  return (uploads ?? []).some((u) => Array.isArray(u?.p) && u.p.some((x) => Array.isArray(x) && x[1] === 5));
}

/** m:ss for a clock in milliseconds. */
export function recClock(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Where to start. `at` is either a moment in milliseconds (a shared link) or a
 * reason a report sent ('rage_click', 'dead_click', 'error', 'click'): the first
 * marker of that kind, LEAD_MS before it. Anything else starts at 0.
 */
// E10: reports send either a reason word or the event key itself (Friction sends 'rageclick' / 'dead_click').
const REASON = { rage_click: 'rage', rageclick: 'rage', dead_click: 'dead', dead_swipe: 'dead', error: 'error', exception: 'error', click: 'click', rage: 'rage', dead: 'dead' };
export function startAt(timeline, at) {
  if (!timeline) return 0;
  if (typeof at === 'string' && /^\d{1,9}$/.test(at)) return Math.min(Number(at), timeline.duration ?? 0);
  const kind = REASON[at];
  if (!kind) return 0;
  const first = (timeline.markers ?? []).find((m) => m.kind === kind);
  return first ? Math.max(0, first.t - LEAD_MS) : 0;
}

/** Severity colour of a marker on the timeline: red = broken, amber = leak, neutral otherwise (voice.md). */
export function markerTone(kind) {
  if (kind === 'error') return 'error';
  if (kind === 'rage' || kind === 'dead') return 'warning';
  return 'neutral';
}

/** The plain-English event rail: every marker with its clock. Typed text is never shown, only that a field was used. */
export function railRows(timeline) {
  return (timeline?.markers ?? []).map((m) => ({ t: m.t, clock: recClock(m.t), kind: m.kind, label: m.label, tone: markerTone(m.kind) }));
}

/** The errors drawer: only the script errors, in order. */
export function errorRows(timeline) {
  return railRows(timeline).filter((r) => r.kind === 'error');
}

/**
 * The link that opens this recording at this moment. It is an app address, so only
 * someone signed in with a seat in this workspace can open it.
 */
export function shareLink(origin, ws, session, t) {
  const q = new URLSearchParams({ session, at: String(Math.max(0, Math.floor(Number(t) || 0))) });
  if (ws) q.set('ws', ws);
  return `${origin}/app/#/replays?${q.toString()}`;
}

/**
 * Keyboard: Space plays/pauses, ← / → move 5 s, 1–4 pick a speed, S toggles idle skipping.
 * Returns the action for a key, or null for a key the player ignores.
 */
export function keyAction(key) {
  if (key === ' ' || key === 'k') return { type: 'toggle' };
  if (key === 'ArrowLeft') return { type: 'nudge', by: -5000 };
  if (key === 'ArrowRight') return { type: 'nudge', by: 5000 };
  if (key === 's' || key === 'S') return { type: 'skip' };
  const n = Number(key);
  if (Number.isInteger(n) && n >= 1 && n <= REC_SPEEDS.length) return { type: 'speed', speed: REC_SPEEDS[n - 1] };
  return null;
}
