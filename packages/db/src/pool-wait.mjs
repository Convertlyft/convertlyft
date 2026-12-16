/**
 * CVL-968 (a) (owner 17 Nov, Orchestrator's grill Q4): HOW LONG A REQUEST WAITS FOR A DATABASE CONNECTION, per request
 * type, so (b)'s staging load test is sized from measured waits, not guesses (scale doc 10 Nov, S8a + S13).
 *
 * timeConnects(pool, label) wraps one pg Pool's connect(): the time from asking the pool to holding a client goes into
 * a histogram in memory, and a connect the pool gave up on (its connectionTimeoutMillis) counts pool_busy. pg's own
 * pool.query() asks through connect(), so every query is timed. Per (UTC day, kind, pool) it keeps the count, the busy
 * count, the max and WAIT_EDGES_MS buckets; 0596's daily table adds them up across instances, and p50/p95 are
 * read from the buckets in SQL (0596's db_pool_wait_pct).
 *
 * ON EVERY REQUEST'S PATH, so (Orchestrator's asks, 17 Nov):
 * - The wrapper adds no await and no I/O: the original connect, one clock read before and after, an in-memory add.
 * - A flush never fails or slows a request. At most once per FLUSH_EVERY_MS per instance, and only when the pool has
 *   room and nobody waiting, it starts one upsert on a client of its own, NOT awaited; a failure is caught, counted
 *   (flush_failed) and its counts kept for the next flush. The flush's own connect is not timed.
 *   ponytail: an instance that dies before its next flush loses its counts, so the figures read "at least".
 * - The kind is the ROUTE FILE's, never the URL, so no site path or id reaches the table. Unset or odd: 'other'.
 *   The archive router runs each request in an AsyncLocalStorage (globalThis[KIND_ALS_KEY]) holding its route pattern,
 *   so concurrent requests in one instance keep their own kind; a single-route function sets globalThis[KIND_KEY].
 *   It is read when connect() is CALLED: pg-pool may answer a queued connect from another request's release.
 *
 * The store lives on globalThis: the stats service (apps/web) and vendor/db each bundle a copy of this module, and an
 * instance must keep one store. Only pools that connect as the table's owner (postgres) write it, through
 * pool-wait-flush.mjs (the only file that names the table); a lane's own role (cvl_ingest) and the stats role
 * (cvl_dashboard) only record, so neither needs a grant, and the dashboard pools' code never names the table (0211's
 * test holds the dashboard role to exactly the relations its code names).
 */
export const WAIT_EDGES_MS = Object.freeze([1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 3000]);
export const FLUSH_EVERY_MS = 60_000;
export const KIND_KEY = '__cvlPoolKind';
export const KIND_ALS_KEY = '__cvlPoolKindAls';
const STORE_KEY = '__cvlPoolWait__';
const TIMED = Symbol.for('cvl.poolWait.timed');
const KIND_RE = /^\/[A-Za-z0-9/_.:[\]-]{0,118}$/;

/** The instance's store (pool-wait-flush.mjs writes it). */
export const store = () => (globalThis[STORE_KEY] ??= { cells: new Map(), failed: 0, lastFlush: Date.now(), inFlight: false });

/** Bucket index: the first edge the wait is under; past the last edge, the last bucket. */
export function bucketOf(ms) {
  const i = WAIT_EDGES_MS.findIndex((edge) => ms < edge);
  return i === -1 ? WAIT_EDGES_MS.length : i;
}

const kindNow = () => {
  const k = globalThis[KIND_ALS_KEY]?.getStore() ?? globalThis[KIND_KEY];
  // A run of 8+ hex characters with a digit in it is an id, never a route file's pattern: refused even if a caller
  // set the kind from a URL.
  const id = typeof k === 'string' && (k.match(/[0-9a-f]{8,}/gi) ?? []).some((run) => /\d/.test(run));
  return typeof k === 'string' && KIND_RE.test(k) && !id ? k : 'other';
};

/** A connect the pool gave up on: no free client in time, or a connect that timed out (driver.ts isPoolBusy's words). */
const isBusy = (error) => /timeout exceeded when trying to connect|Connection terminated due to connection timeout/
  .test(String(error?.message ?? ''));

/** One connect's outcome, in memory only. */
export function note(label, ms, error, now = Date.now(), kind = kindNow()) {
  if (error && !isBusy(error)) return;
  const key = `${new Date(now).toISOString().slice(0, 10)}|${kind}|${label}`;
  const s = store();
  let c = s.cells.get(key);
  if (!c) s.cells.set(key, (c = { n: 0, busy: 0, max: 0, b: new Array(WAIT_EDGES_MS.length + 1).fill(0) }));
  if (error) { c.busy += 1; return; }
  c.n += 1;
  c.max = Math.max(c.max, Math.round(ms));
  c.b[bucketOf(ms)] += 1;
}

function maybeFlush(pool, connect, write, now = Date.now()) {
  const s = store();
  if (s.inFlight || s.cells.size === 0 || now - s.lastFlush < FLUSH_EVERY_MS) return;
  // Nobody queued, and an idle client or room for one more: the flush never makes a request wait.
  const full = pool.options?.max !== undefined && pool.totalCount >= pool.options.max && !(pool.idleCount > 0);
  if (pool.waitingCount > 0 || full) return;
  s.inFlight = true;
  s.lastFlush = now;
  void write(connect).catch(() => { s.inFlight = false; });
}

/**
 * Times every connect() of `pool` under `label` (which pool: 'driver', 'shared', 'stats', a role's name). Idempotent.
 * With `write` (pool-wait-flush.mjs's flushPoolWaits, for a pool that connects as the table's owner) it also
 * writes the instance's store now and then; without, it only records and another pool writes.
 */
export function timeConnects(pool, label, { write } = {}) {
  if (!pool || pool[TIMED]) return pool;
  const connect = pool.connect.bind(pool);
  pool[TIMED] = true;
  pool.connect = function timedConnect(cb) {
    const t0 = performance.now();
    const kind = kindNow();
    if (typeof cb === 'function') {
      return connect((error, client, release) => {
        note(label, performance.now() - t0, error, Date.now(), kind);
        if (write) maybeFlush(pool, connect, write);
        cb(error, client, release);
      });
    }
    return new Promise((resolve, reject) => connect((error, client) => {
      note(label, performance.now() - t0, error, Date.now(), kind);
      if (write) maybeFlush(pool, connect, write);
      if (error) reject(error); else resolve(client);
    }));
  };
  return pool;
}

/** Test seam: an empty store, flushed just now. */
export function resetPoolWaitsForTesting(now = Date.now()) {
  globalThis[STORE_KEY] = { cells: new Map(), failed: 0, lastFlush: now, inFlight: false };
}
/** Test seam: the store itself. */
export const poolWaitStoreForTesting = () => store();
