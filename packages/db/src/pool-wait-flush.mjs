import { store, timeConnects } from './pool-wait.mjs';
import { roomStore } from './room-load.mjs';

/**
 * CVL-968 (a): writes an instance's connection waits (pool-wait.mjs) to db_pool_wait_daily (0596). Its own file so only
 * the pools that connect as the table's owner bundle it: timeAndWrite(pool, label). The stats service's code never
 * names the table (packages/db/tests/cvl-dashboard-0211.test.ts).
 */
export { timeConnects };

const FLUSH_SQL = `
  insert into db_pool_wait_daily as t (day, kind, pool, n, busy, max_ms, buckets, flush_failed)
  select d::date, k, p, n, b, m, string_to_array(bk, ',')::bigint[], f
    from unnest($1::text[], $2::text[], $3::text[], $4::bigint[], $5::bigint[], $6::int[], $7::text[], $8::bigint[])
      as u (d, k, p, n, b, m, bk, f)
  on conflict (day, kind, pool) do update set
    n = t.n + excluded.n, busy = t.busy + excluded.busy, max_ms = greatest(t.max_ms, excluded.max_ms),
    buckets = (select array_agg(x + y order by i) from unnest(t.buckets, excluded.buckets) with ordinality as z (x, y, i)),
    flush_failed = t.flush_failed + excluded.flush_failed`;

// CVL-966: the rooms' load times (room-load.mjs) into room_load_daily (0602), with the same flush.
const ROOM_FLUSH_SQL = `
  insert into room_load_daily as t (day, room, ws, win, outcome, n, max_ms, buckets, flush_failed)
  select d::date, r, w, k, o, n, m, string_to_array(bk, ',')::bigint[], f
    from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::bigint[], $7::int[], $8::text[], $9::bigint[])
      as u (d, r, w, k, o, n, m, bk, f)
  on conflict (day, room, ws, win, outcome) do update set
    n = t.n + excluded.n, max_ms = greatest(t.max_ms, excluded.max_ms),
    buckets = (select array_agg(x + y order by i) from unnest(t.buckets, excluded.buckets) with ordinality as z (x, y, i)),
    flush_failed = t.flush_failed + excluded.flush_failed`;

function merge(cells, batch) {
  for (const [key, c] of batch) {
    const old = cells.get(key);
    if (!old) { cells.set(key, c); continue; }
    old.n += c.n; old.max = Math.max(old.max, c.max);
    if (c.busy !== undefined) old.busy += c.busy; // a room cell has no busy count
    c.b.forEach((v, i) => { old.b[i] += v; });
  }
}

/**
 * Takes a store's cells and its failed count out, for one write; put back on failure (counted once more). With
 * `keepFrom` (a YYYY-MM-DD), cells of days before it are not put back (BL #2651 LOW-3: a table that is missing for days
 * would otherwise keep every day's cells); they are counted as dropped.
 */
function take(st, keepFrom = null) {
  const batch = [...st.cells];
  const failed = st.failed;
  st.cells.clear();
  st.failed = 0;
  return {
    batch, failed,
    back: () => {
      const kept = keepFrom ? batch.filter(([key]) => key.slice(0, 10) >= keepFrom) : batch;
      // dropped counts loads, as the cap and the backoff do (a wait store has no dropped count: its keys are few)
      if (kept.length < batch.length && st.dropped !== undefined) st.dropped += batch.filter(([key]) => key.slice(0, 10) < keepFrom).reduce((t, [, c]) => t + c.n, 0);
      merge(st.cells, kept);
      st.failed = failed + 1;
    },
  };
}
/**
 * Orch #2651 (3): with room_load_daily missing (42P01: code live before 0602, or the table dropped under it) the room
 * counts are dropped, not put back, and the room write waits ROOM_BACKOFF_MS before it is tried again: no retry every
 * minute, and the store stays inside ROOM_CELLS_MAX meanwhile (room-load.mjs).
 */
export const ROOM_BACKOFF_MS = 60 * 60_000;
const columns = (rows, n) => Array.from({ length: n }, (_, col) => rows.map((r) => r[col]));

/**
 * Writes both stores with `connect` (the pool's own, untimed). Never throws. Exported for tests. Each table's write is
 * its own statement: one that fails puts back only its own counts, so the other is never written twice.
 */
export async function flushPoolWaits(connect) {
  const s = store();
  const waits = take(s);
  const rooms = take(roomStore(), new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)); // yesterday (UTC) on
  // BL #2651 NIT-3: loads the store dropped (its cap, a missing table, days too old to put back) are said once a flush,
  // as a log line (the table may be what is missing), then counted afresh.
  const lost = roomStore();
  if (lost.dropped > 0) {
    try { console.info(JSON.stringify({ metric: 'room_load.dropped', loads: lost.dropped })); } catch { /* never the flush's failure */ }
    lost.dropped = 0;
  }
  let client;
  let broken;
  try {
    client = await connect();
  } catch (error) {
    broken = error;
  }
  try {
    if (!client) {
      waits.back();
      rooms.back();
      return;
    }
    if (waits.batch.length) {
      try {
        const rows = waits.batch.map(([key, c], i) => [...key.split('|'), c.n, c.busy, c.max, c.b.join(','), i === 0 ? waits.failed : 0]);
        await client.query(FLUSH_SQL, columns(rows, 8));
      } catch (error) { broken = error; waits.back(); }
    } else if (waits.failed) s.failed += waits.failed; // no wait row to carry it: kept for the next
    const rs = roomStore();
    if (rooms.batch.length && Date.now() < (rs.pausedUntil ?? 0)) {
      rs.dropped += rooms.batch.reduce((t, [, c]) => t + c.n, 0); // paused: the table is missing
      rs.failed += rooms.failed;
    } else if (rooms.batch.length) {
      try {
        const rows = rooms.batch.map(([key, c], i) => [...key.split('|'), c.n, c.max, c.b.join(','), i === 0 ? rooms.failed : 0]);
        await client.query(ROOM_FLUSH_SQL, columns(rows, 9));
        rs.pausedUntil = 0;
      // A failed statement leaves the client usable (no transaction): it is not destroyed for it (BL #2651 LOW-3).
      } catch (error) {
        if (error?.code === '42P01') {
          rs.dropped += rooms.batch.reduce((t, [, c]) => t + c.n, 0);
          rs.failed += rooms.failed + 1;
          rs.pausedUntil = Date.now() + ROOM_BACKOFF_MS;
        } else rooms.back();
      }
    } else if (rooms.failed) rs.failed += rooms.failed;
  } finally {
    try { client?.release(broken); } catch { /* the pool's own trouble, not the request's */ }
    s.inFlight = false;
  }
}

/** Times `pool` and writes the instance's store through it (a pool that connects as the table's owner). */
export const timeAndWrite = (pool, label) => timeConnects(pool, label, { write: flushPoolWaits });
