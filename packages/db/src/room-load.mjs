/**
 * CVL-966 (owner 17 Nov, Orchestrator's grill Q3): HOW LONG EACH DASHBOARD ROOM TAKES TO LOAD, so a room has a p95.
 *
 * The stats service (apps/web/server.mjs handleRequest) notes one read per request: the room (its route, from a fixed
 * list, never the URL), the site (its id), the window's size class, the outcome and the time from the request
 * arriving to its answer. The counts sit in memory per (UTC day, room, site, window, outcome): n, the max and
 * ROOM_EDGES_MS buckets. pool-wait-flush.mjs adds them to 0602's daily table in the flush it already runs, at most
 * once a minute per instance, never awaited by a request; p50/p95 are read from the buckets in SQL (room_load_pct).
 *
 * ON EVERY REQUEST'S PATH, so (as CVL-968 a): no await and no I/O here, an in-memory add only; the caller wraps the
 * call so a throw here never reaches a request. No URL, path, query, page text or person reaches a key.
 * ponytail: an instance that dies before its next flush loses its counts, so the figures read "at least".
 *
 * The store lives on globalThis: the stats service and vendor/db each bundle a copy of this module, and an instance must
 * keep one store. This file never names the table (cvl-dashboard-0211 reads the stats service's code for the relations
 * it names); only pool-wait-flush.mjs does.
 */
// 4 s and 8 s (half the rooms' limit, and the limit) are edges, so "p95 over 4 s" is read exactly from the buckets.
export const ROOM_EDGES_MS = Object.freeze([100, 200, 500, 1000, 2000, 3000, 4000, 5000, 6000, 8000, 10000, 15000]);
/** What a refusal helper marks on the response (server.mjs): the reason the room said instead of an answer. */
export const ROOM_REFUSED = Symbol.for('cvl.roomLoad.refused');
export const ROOM_OUTCOMES = Object.freeze(['ok', 'cached', 'too_slow', 'too_big', 'busy', 'archived', 'error', 'client', 'left']);
export const ROOM_WINDOWS = Object.freeze(['default', '1d', '7d', '30d', '90d', 'longer', 'since', 'other']);
const STORE_KEY = '__cvlRoomLoad__';
// BL #2651 LOW-3: a store whose flushes keep failing (0602 missing) keeps its cells, so it is capped. A day holds about
// 50 rooms x 10 sites x a few windows and outcomes, far under this.
// ponytail: a new key past the cap is dropped (counted in `dropped`); a per-site cap if one site ever floods it.
export const ROOM_CELLS_MAX = 5000;
const ROOM_RE = /^(other|\/[a-z0-9-]{1,40})$/;
const WS_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The instance's store (pool-wait-flush.mjs writes it). */
export const roomStore = () => (globalThis[STORE_KEY] ??= { cells: new Map(), failed: 0, dropped: 0 });

/** Bucket index: the first edge the time is under; past the last edge, the last bucket. */
export function roomBucketOf(ms) {
  const i = ROOM_EDGES_MS.findIndex((edge) => ms < edge);
  return i === -1 ? ROOM_EDGES_MS.length : i;
}

const DAY_MS = 86_400_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** The window's size class from a request's from/to (dates or timestamps): never the dates themselves. */
export function windowClass(from, to) {
  if (!from && !to) return 'default';
  if (!from) return 'other';
  const a = Date.parse(from);
  const b = to ? Date.parse(to) : NaN;
  if (Number.isNaN(a)) return 'other';
  if (!to) return 'since';
  if (Number.isNaN(b) || b < a) return 'other';
  const days = DATE_ONLY.test(to) ? Math.round((b - a) / DAY_MS) + 1 : Math.ceil((b - a) / DAY_MS);
  return days <= 1 ? '1d' : days <= 7 ? '7d' : days <= 31 ? '30d' : days <= 92 ? '90d' : 'longer';
}

/** One request's load, in memory only. A field outside its list is coerced, never written as given. */
export function noteRoom(room, ws, win, outcome, ms, now = Date.now()) {
  const r = typeof room === 'string' && ROOM_RE.test(room) ? room : 'other';
  const w = typeof ws === 'string' && WS_RE.test(ws) ? ws : '-';
  const k = ROOM_WINDOWS.includes(win) ? win : 'other';
  const o = ROOM_OUTCOMES.includes(outcome) ? outcome : 'error';
  const key = `${new Date(now).toISOString().slice(0, 10)}|${r}|${w}|${k}|${o}`;
  const s = roomStore();
  let c = s.cells.get(key);
  if (!c) {
    if (s.cells.size >= ROOM_CELLS_MAX) { s.dropped += 1; return; }
    s.cells.set(key, (c = { n: 0, max: 0, b: new Array(ROOM_EDGES_MS.length + 1).fill(0) }));
  }
  const t = Math.max(0, Math.round(ms));
  c.n += 1;
  c.max = Math.max(c.max, t);
  c.b[roomBucketOf(t)] += 1;
}

/** Test seam: an empty store. */
export function resetRoomLoadsForTesting() {
  globalThis[STORE_KEY] = { cells: new Map(), failed: 0, dropped: 0 };
}
