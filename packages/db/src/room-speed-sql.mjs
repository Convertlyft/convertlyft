/**
 * CVL-966: reading room_load_daily (0602), shared by the ops alerter (the DAILY line, rule room_slow) and
 * scripts/room-speed.mjs (the Orchestrator's read-only read). Plain JS so both a .ts and a script import it.
 *
 * Which loads count: every outcome but `cached` (a ~0 ms answer from memory would hide a slow room), `client` (a bad
 * request, answered at once) and `left` (the browser stopped waiting). Refusals stay in: they are the slow reads.
 * The counts are AT LEAST what happened (an instance that stops before its next flush loses what it held).
 */
export const ROOM_SLOW_MS = 4000; // half the rooms' 8 s limit; an edge of ROOM_EDGES_MS, so the test is exact
export const ROOM_SLOW_MIN_N = 20; // loads a day before a room's p95 is judged
export const ROOM_LINE_MAX = 8; // rooms per site in the DAILY line
const COUNTED = `outcome not in ('cached', 'client', 'left')`;
// Buckets 1..7 hold the loads under 4000 ms (edges 100 200 500 1000 2000 3000 4000).
const UNDER_SLOW = `(select coalesce(sum(v), 0) from unnest(b[1:7]) v)`;

/**
 * One UTC day ($1), per room and site and per room over all sites (ws null): loads, p50, p95, max. It reads
 * room_load_daily only (Orch #2651: the read-only login needs 0602's SELECT and nothing else); which sites are big is
 * the caller's (the alerter's BIG_SITE_SESSIONS). roomLines orders them (slowest p95 first).
 */
export const ROOM_DAY_SQL = `
  with d as (select room, ws, sum(n)::bigint n, max(max_ms) max_ms, room_load_buckets(buckets) b
               from room_load_daily where day = $1::date and ${COUNTED} group by grouping sets ((room, ws), (room)))
  select d.room, d.ws, d.n::int n, d.max_ms, room_load_pct(d.b, 0.5) p50, room_load_pct(d.b, 0.95) p95,
         (${UNDER_SLOW} < 0.95 * d.n) slow
    from d where d.n > 0 order by d.ws nulls last, d.room`;

/** The sites the alerter calls big ($1 = BIG_SITE_SESSIONS), for marking ROOM_DAY_SQL's rows. Owner pool only. */
export const BIG_SITES_SQL = `select workspace_id::text ws from workspace_stats where sessions_total >= $1::bigint`;

/**
 * room_slow: a room on a site whose p95 was at or over ROOM_SLOW_MS on BOTH of the two whole UTC days before $1 (a
 * date), with at least $2 counted loads each day. One row per room × site, with both days' figures.
 */
export const ROOM_SLOW_SQL = `
  with d as (select day, room, ws, sum(n)::bigint n, room_load_buckets(buckets) b from room_load_daily
              where day in ($1::date - 1, $1::date - 2) and ${COUNTED} and ws <> '-' group by 1, 2, 3)
  select room, ws, string_agg(day::text || ' p95 ' || room_load_pct(b, 0.95) || ' ms over ' || n || ' loads', '; ' order by day) days
    from d where n >= $2::bigint and ${UNDER_SLOW} < 0.95 * n
   group by room, ws having count(*) = 2 order by 1, 2`;

const mask = (ws) => (ws && ws !== '-' ? ws.slice(0, 8) : ws);

/** The DAILY line's rows → its text: each site marked `big`, then all sites, at most ROOM_LINE_MAX rooms each. */
export function roomLines(rows, max = ROOM_LINE_MAX) {
  const fmt = (r) => `${r.room} ${r.p50}/${r.p95}${r.slow ? '!' : ''} (${r.n})`;
  const ms = (p) => (p === null || p === undefined ? -1 : p.startsWith('>') ? Number(p.slice(1)) + 1 : Number(p));
  rows = [...rows].sort((a, b) => ms(b.p95) - ms(a.p95) || ms(b.p50) - ms(a.p50) || b.n - a.n || a.room.localeCompare(b.room));
  const out = [];
  const big = [...new Set(rows.filter((r) => r.ws && r.big).map((r) => r.ws))].sort();
  for (const ws of big) out.push(`  site ${mask(ws)}: ${rows.filter((r) => r.ws === ws).slice(0, max).map(fmt).join(', ')}`);
  const all = rows.filter((r) => r.ws === null);
  if (all.length) out.push(`  all sites: ${all.slice(0, max).map(fmt).join(', ')}`);
  return out;
}
