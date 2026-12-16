// R5 — WHAT THE LIVE PAGE IS ENTITLED TO SAY ABOUT ITSELF.
//
// WHAT WAS WRONG. Measured on production: the page said "streaming", under a
// pulsing green dot, over a site whose newest event was 27 days old. The word
// is a claim about now, and it was being made about August. The pane sitting
// on the same page said nothing was arriving, so the product contradicted
// itself in two places on one screen.
//
// FIVE MINUTES, NOT TWELVE HOURS. The first fix borrowed 12 hours from the
// "Nothing has reached us from this site" watch rule (`QUIET_HOURS`,
// packages/db/src/watch-rules.ts). That threshold answers "is the install
// dead?", a different question: at 12 hours the page still said "streaming"
// [removed when published: a note that named a real site or a private business detail]
// shop whose newest event was 80 minutes old. "Streaming" claims someone is
// here NOW, and "now" on this page is already defined — the sidebar badge has
// always counted "people on the site now" as the last 5 minutes. One window for
// both, so the word and the badge cannot disagree. The page polls every 10
// seconds, so a 5-minute window never flickers between polls.
//
// Under an hour the age is said in minutes, to 48 hours in hours, then in
// whole days, exactly as R1 says durations are said everywhere else.
import { wallMs } from './reportZone';

export const NOW_MINUTES = 5;
const HOURS_TO_DAYS = 48;

// `LIVE_POLL_MS` lives in liveFormat.js, which the sidebar and Home's live chip already read, so the
// dashboard's first load does not carry this file for one number (CVL-693). Re-exported here.
export { LIVE_POLL_MS } from './liveFormat';

/** The tracker's report of a page load it dropped as a bot. Never a person:
 *  in production every one of them has no session. */
const BOT_KEY = 'bot_filtered';

/** A row as EVENTS_RECENT_SQL returns it (the fields read here).
 *  @typedef {{ d?: string, t?: string, key?: string, session?: string | null }} LiveEvent */

/**
 * An event row's instant. EVENTS_RECENT_SQL formats times as the site's wall
 * clock (its report zone, K2), so they are read in that zone — never in the
 * browser's own zone, which put every event hours away outside the Gulf.
 * @param {LiveEvent} e
 */
export function eventTime(e) {
  return wallMs(`${e.d}T${e.t}`);
}

/**
 * The rows that are people's: bot reports left out.
 * @template {LiveEvent} T
 * @param {T[] | null | undefined} events
 * @returns {T[]}
 */
export function realEvents(events) {
  return (events ?? []).filter((e) => e && e.key !== BOT_KEY);
}

/** Distinct visits among the real rows in view. A missing session is nobody.
 *  @param {LiveEvent[] | null | undefined} events */
export function peopleInView(events) {
  return new Set(realEvents(events).map((e) => e.session).filter(Boolean)).size;
}

/** People on the site now: distinct real visits with an event in the last
 *  NOW_MINUTES. The sidebar badge and the page's "streaming" share it.
 *  @param {LiveEvent[] | null | undefined} events
 *  @param {number} [now] */
export function peopleNow(events, now = Date.now()) {
  const cutoff = now - NOW_MINUTES * 60_000;
  const seen = new Set();
  for (const e of realEvents(events)) {
    if (!e.d || !e.t || !e.session) continue;
    if (eventTime(e) >= cutoff) seen.add(e.session);
  }
  return seen.size;
}

/** The newest real event's instant as ISO, or null when only bots (or
 *  nothing) arrived. A bot report is not evidence that anyone is here.
 *  @param {LiveEvent[] | null | undefined} events
 *  @returns {string | null} */
export function newestAt(events) {
  let newest = null;
  for (const e of realEvents(events)) {
    const at = eventTime(e);
    if (!Number.isNaN(at) && (newest === null || at > newest)) newest = at;
  }
  return newest === null ? null : new Date(newest).toISOString();
}

/**
 * The status word under the Live heading, or null when there is nothing to
 * claim — a site that has never sent an event is not streaming and is not
 * stale either, and inventing a label for it would be the page talking about
 * something it has not measured.
 *
 * @param {{ newestAt: string | null, now?: Date, paused?: boolean, failing?: boolean }} input
 *   `newestAt` is the newest real event's own timestamp. `failing` is the
 *   page's own read failing: what is on screen is not being updated, so it is
 *   never "streaming", however fresh its last event was.
 * @returns {string | null}
 */
export function liveLabel({ newestAt: newest, now = new Date(), paused = false, failing = false }) {
  if (paused) return 'paused';
  if (failing) return 'not updating';
  if (typeof newest !== 'string') return null;
  const at = Date.parse(newest);
  if (Number.isNaN(at)) return null;

  const minutes = (now.getTime() - at) / 60_000;
  // A timestamp ahead of our clock is not evidence that events are arriving,
  // but it is not staleness either. "Not old" is the honest reading.
  if (minutes <= NOW_MINUTES) return 'streaming';

  const wholeMinutes = Math.floor(minutes);
  if (wholeMinutes < 60) return `Last event ${wholeMinutes} ${wholeMinutes === 1 ? 'minute' : 'minutes'} ago`;
  const whole = Math.floor(minutes / 60);
  if (whole <= HOURS_TO_DAYS) return `Last event ${whole} ${whole === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.floor(whole / 24);
  return `Last event ${days} ${days === 1 ? 'day' : 'days'} ago`;
}
