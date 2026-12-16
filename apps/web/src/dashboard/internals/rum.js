// L1 (docs/design/SPEED-SCALE-BUILD.md; master plan 4.2): HOW FAST ROOMS OPEN FOR REAL PEOPLE.
//
// Measured the way the lab harness measures it (scripts/perf/room-switch.mjs): from the room
// change — or from page load, for a cold load — to the first frame where <main> shows the new
// room with no skeleton. Samples are batched and sent with sendBeacon to /api/rum when the tab
// is hidden or every 30 s; the server keeps a daily histogram (staging/api/_lib/rum.mjs).
// Only a room name, a kind and a duration leave the page: no URL, no workspace, no figure.
//
// kind: warm        a switch whose room code was already loaded
//       warm-fetch  a switch that fetched a script while it ran (the room's chunk)
//       cold-hint   a page load of a browser that was signed in last time (C7's early reads)
//       cold-nohint a page load without that hint
// A cold load is not reported when the person typed or clicked before the room was drawn (they
// were signing in, so the time is theirs, not ours), when the browser cannot say whether they did
// (no 'first-input' timing, e.g. Safari), or when the tab was hidden while it loaded. A room that is
// not drawn within 15 s is dropped, not reported as 15 s. While a switch is pending the shell keeps
// the old room on screen marked aria-busy: that is never "drawn", even if its own figures change.
import { readBootHint } from '../../shell/boot-hint';

/** Every room RoomSwitch serves (staging/api/_lib/rum.mjs ROOMS is the same list; a test holds them equal). */
export const ROOMS = Object.freeze([
  'home', 'ask', 'insights', 'live', 'errors', 'health', 'friction', 'analytics', 'channels', 'funnels', 'paths', 'sessions',
  'replays', 'heatmaps', 'seo', 'swaps', 'digests', 'notifications', 'install', 'setup',
  'destinations', 'developer', 'connected-apps', 'settings', 'billing',
  'page-types', // PT8 (#701): the Page types room
  'seo-reports', // CVL-540
  'reviews', // CVL-519: Site reviews
  'desk', // CVL-916: AI at work
]);

const ENDPOINT = '/api/rum';
const GIVE_UP_MS = 15_000;
const FLUSH_EVERY_MS = 30_000;
const BATCH = 50;
const SKELETON = 'main .MuiSkeleton-root, main [data-skeleton], [data-room-loading], main[aria-busy="true"], main [aria-busy="true"]';
const isScript = (e) => e.initiatorType === 'script' || /\.js(\?|$)/.test(e.name);

/** The first click or key press, ms from page load; null when there was none yet; 'unknown' when
 *  the browser does not report it (then a cold load cannot be told apart from a sign-in). */
function defaultFirstInputAt() {
  if (!globalThis.PerformanceObserver?.supportedEntryTypes?.includes('first-input')) return 'unknown';
  return performance.getEntriesByType('first-input')[0]?.startTime ?? null;
}

/** The room a hash names; the bare route is Home. */
export function pageOfHash(hash) {
  const m = /^#\/([a-z-]*)/.exec(hash || '');
  return m && m[1] ? m[1] : 'home';
}

const mainText = (doc) => doc.querySelector('main')?.textContent ?? '';
const drawn = (doc, before) => {
  const text = mainText(doc);
  return text.trim().length > 40 && text !== before && !doc.querySelector(SKELETON);
};

/**
 * The beacon, with its world passed in (the dashboard uses the defaults; tests pass their own).
 * @param {{ win?: any, doc?: any, now?: () => number, raf?: (f: () => void) => unknown, send?: (url: string, body: string) => unknown,
 *   bootHint?: () => unknown, firstInputAt?: () => number | null | 'unknown', scriptCount?: (() => number) | null }} [world]
 */
export function createRum({
  win = window,
  doc = document,
  now = () => performance.now(),
  raf = (f) => requestAnimationFrame(f),
  send = (url, body) => navigator.sendBeacon?.(url, new Blob([body], { type: 'text/plain' })),
  bootHint = () => readBootHint(),
  firstInputAt = defaultFirstInputAt,
  // Counted by an observer, not read from the resource list: the browser stops adding to that list
  // after 250 entries, and the dashboard's polling fills it.
  scriptCount = null,
} = {}) {
  let scriptsSeen = 0;
  let observer = null;
  const countScripts = (entries) => {
    for (const e of entries) if (isScript(e)) scriptsSeen += 1;
  };
  // takeRecords(): entries the observer has not delivered yet still count, so a fetch that ended
  // in the same frame the room was drawn is not filed as a plain switch.
  const scripts = scriptCount ?? (() => {
    if (observer) countScripts(observer.takeRecords());
    return scriptsSeen;
  });
  const queue = [];
  let started = false;
  let page = pageOfHash(win.location.hash);
  let hiddenSeen = Boolean(doc.hidden);

  const push = (room, kind, ms) => {
    if (!ROOMS.includes(room)) return;
    queue.push({ room, kind, ms: Math.round(ms) });
    if (queue.length >= BATCH) flush();
  };

  function flush() {
    if (!queue.length) return;
    send(ENDPOINT, JSON.stringify({ samples: queue.splice(0, BATCH) }));
  }

  /** Watch frames until `ready()` holds, then call `done(at)`; give up after GIVE_UP_MS. */
  const watch = (from, ready, done, alive = () => true) => {
    const step = () => {
      if (!alive()) return;
      const at = now();
      if (at - from > GIVE_UP_MS) return;
      if (ready()) done(at);
      else raf(step);
    };
    raf(step);
  };

  function start() {
    if (started) return;
    started = true;
    page = pageOfHash(win.location.hash); // the room on screen when the beacon starts
    if (!scriptCount && typeof globalThis.PerformanceObserver === 'function') {
      try {
        observer = new PerformanceObserver((list) => countScripts(list.getEntries()));
        observer.observe({ type: 'resource' });
      } catch {
        // no resource timing here: every switch reads as 'warm'
      }
    }
    // Cold: page load to the first frame of the room, unless the person acted first or the tab hid.
    // The beacon loads after the first paint (SideMenu fetches it), so a room already drawn as it
    // starts has a time nobody saw: no sample, rather than a late one.
    const drawnBefore = drawn(doc, '');
    const coldRoom = page;
    const kind = bootHint() ? 'cold-hint' : 'cold-nohint';
    watch(0, () => drawn(doc, ''), (at) => {
      const input = firstInputAt();
      if (drawnBefore || input === 'unknown' || hiddenSeen || doc.hidden || (input !== null && input < at)) return;
      push(coldRoom, kind, at);
    });
    // Warm: a hash change that changes the room.
    let seq = 0;
    win.addEventListener('hashchange', () => {
      const next = pageOfHash(win.location.hash);
      if (next === page) return;
      page = next;
      const mine = ++seq;
      const t0 = now();
      const before = mainText(doc);
      const scriptsBefore = scripts();
      watch(t0, () => drawn(doc, before), (at) => {
        push(next, scripts() > scriptsBefore ? 'warm-fetch' : 'warm', at - t0);
      }, () => mine === seq && !doc.hidden);
    });
    doc.addEventListener('visibilitychange', () => {
      if (doc.hidden) {
        hiddenSeen = true;
        flush();
      }
    });
    win.setInterval?.(flush, FLUSH_EVERY_MS);
  }

  return { start, flush };
}

let shared = null;
/** Start the dashboard's beacon once (SideMenu calls it: it is mounted on every signed-in room). */
export function startRum() {
  if (typeof window === 'undefined') return;
  shared ??= createRum();
  shared.start();
}
