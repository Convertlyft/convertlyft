// CVL-838 (owner 2026-11-08): the DAY-LEVEL ROLLUP GRAIN. rollup_local_day (0572) holds rollup_hour's rows summed into each
// site's own report days; a long window reads a day row where it can and the hours everywhere else, so a 30-day read takes
// [removed when published: a note that named a real site or a private business detail]
// grains). Behind CVL_ROLLUP_DAY_READS (off by default): with it off nothing here runs.
//
// EXACT AT ALL TIMES (0572's triggers): a day row is read only for a built day (below rollup_local_day_state.days_hi) none of
// whose hours is marked changed in rollup_local_day_dirty; that day's hour rows are read otherwise. So a late event, a visitor
// merge or an erasure that rewrites an hour is read from the hours until the writer rebuilds its day.
//
// THE DAY ROW of local day [M, N): one row per (grain, k1, k2, k3) of the hours in it (a move's k3 as days on, K3 below) — n and m summed, ids the sorted
// distinct union of the hours' sketches (no cap: the very hashes a reader of the hours unnests, so nothing exact turns
// estimated), ids_cut any hour's, latest every hour's elements (arrays concatenated; friction_sample's {samples, texts}
// key by key), each ordered as the writer orders them. Readers sum, bool_or and unnest (never index) these columns, so
// the day row answers as its hours did. Its `hour` is M, the UTC instant of the local midnight, so a reader's own
// grouping of hours into the site's days puts it on its day.
import { REPORT_TZ } from './report-tz-sql.mjs';
import { ROLLUP_KEEP_DAYS, dayStart } from './rollup-core-sql.mjs';

/** Whether CVL_ROLLUP_DAY_READS is on: the writer builds day rows and long reads use them. */
export const rollupDayOn = (value = process.env.CVL_ROLLUP_DAY_READS) => ['1', 'on', 'true'].includes(String(value ?? '').trim().toLowerCase());

/** The shortest window, in days, a read takes day rows for (the card: 7 d or more). */
export const DAY_READ_MIN_DAYS = 7;

/** Local midnight (UTC wall clock) of the day holding UTC hour `h` in zone `z`; and the next one after midnight `m`. */
export const localMidnight = (h, z) => `((((((${h}) at time zone 'UTC') at time zone ${z})::date)::timestamp at time zone ${z}) at time zone 'UTC')`;
export const nextMidnight = (m, z) => `((((((${m}) at time zone 'UTC') at time zone ${z})::date + 1)::timestamp at time zone ${z}) at time zone 'UTC')`;

const COLS = 'workspace_id, grain, hour, k1, k2, k3, n, m, ids, ids_cut, latest';
const Z = REPORT_TZ;

/**
 * The rows a reader takes in place of rollup_hour for workspace $1 in its report zone: day rows for clean built days,
 * hour rows at and after days_hi (and heatmap_all's '-infinity'), and the hours of every built day with a marked hour.
 * The branches are disjoint, and each carries an index condition on (workspace_id, hour); the statement's own filters
 * (grain, its window) are pushed into each. CVA-217: days_hi and '-infinity' are two branches, never one OR: an OR is no
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * branch before it leaves it out (days_hi null makes that bound '-infinity' itself).
 */
const DZ_EX = `dz as (select s.days_hi from rollup_local_day_state s where s.workspace_id = $1 and s.zone = ${Z}),
  ex as (select distinct ${localMidnight('x.hour', Z)} m from rollup_local_day_dirty x
    where x.workspace_id = $1 and x.hour < (select days_hi from dz))`;
export const DAY_ROWS = `(with ${DZ_EX}
  select ${COLS.split(', ').map((c) => `d.${c}`).join(', ')} from rollup_local_day d
    where d.workspace_id = $1 and d.zone = ${Z} and d.hour < (select days_hi from dz) and d.hour <> all (array(select m from ex))
  union all
  select ${COLS.split(', ').map((c) => `h.${c}`).join(', ')} from rollup_hour h
    where h.workspace_id = $1 and h.hour >= coalesce((select days_hi from dz), '-infinity'::timestamp)
  union all
  select ${COLS.split(', ').map((c) => `h.${c}`).join(', ')} from rollup_hour h
    where h.workspace_id = $1 and h.hour = '-infinity'::timestamp and h.hour < coalesce((select days_hi from dz), '-infinity'::timestamp)
  union all
  select ${COLS.split(', ').map((c) => `h.${c}`).join(', ')} from rollup_hour h
    where h.workspace_id = $1 and h.hour < (select days_hi from dz)
      and h.hour = any (array(select generate_series(e.m, ${nextMidnight('e.m', Z)} - interval '1 hour', interval '1 hour') from ex e)))`;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * the planner takes there changes with the statement, so a read takes DAY_ROWS only when site $1 has no marked built day:
 * this asks DAY_ROWS' own dz and ex (the same days_hi, the same rule). Site-wide, not the read's window: a marked day
 * outside it sends the read to the hours too, at the flag-off speed, and no endpoint's window maths is copied here.
 */
export const DAY_MARKED_SQL = `with ${DZ_EX} select exists (select 1 from ex) marked`;

const KEYWORD = /^(where|on|group|order|limit|union|join|left|right|full|cross|inner|natural|using|lateral|as)$/i;
/** `sql` with every `from|join rollup_hour [alias]` reading DAY_ROWS instead, under the same name or alias. */
export function withDayRows(sql) {
  return sql.replace(/\b(from|join)\s+rollup_hour\b(?!_)(\s+(?:as\s+)?(\w+))?/gi, (_all, kw, aliasPart, alias) => {
    if (alias && !KEYWORD.test(alias)) return `${kw} ${DAY_ROWS} ${alias}`;
    return `${kw} ${DAY_ROWS} rollup_hour${aliasPart ?? ''}`;
  });
}

/** Whether a read of [from, to] (report dates, inclusive) is long enough to take day rows. */
export const dayWindow = (from, to) => typeof from === 'string' && typeof to === 'string'
  && (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1 >= DAY_READ_MIN_DAYS;

const ORDER = `(e->>'t')::bigint desc nulls last, e->>'s', e->>'id'`;
/** The merged `latest` of jsonb array `lat` (one element per hour row that had one). */
const LATEST = (lat) => `case when ${lat} is null then null
  when (select bool_and(jsonb_typeof(a) = 'array') from jsonb_array_elements(${lat}) a)
    then coalesce((select jsonb_agg(e order by ${ORDER}) from jsonb_array_elements(${lat}) a, jsonb_array_elements(a) e), '[]'::jsonb)
  else (select jsonb_object_agg(ks.k, coalesce((select jsonb_agg(e order by ${ORDER}) from jsonb_array_elements(${lat}) a2,
      jsonb_array_elements(case when jsonb_typeof(a2->ks.k) = 'array' then a2->ks.k else '[]'::jsonb end) e), '[]'::jsonb))
    from (select distinct jsonb_object_keys(a) k from jsonb_array_elements(${lat}) a where jsonb_typeof(a) = 'object') ks) end`;

/** Delete, then build, the day rows of local midnights $2 (timestamp[]) of workspace $1 in zone $3 from its hours. */
export const DAY_DELETE_SQL = `delete from rollup_local_day where workspace_id = $1 and zone = $3 and hour = any ($2::timestamp[])`;
// CVL-866 lever A: each key also as two plain columns, k<n>n (is null) and k<n>v (the value, '' for null), so s and i
// group, sort and join on columns that Postgres can merge or hash: NULL still matches NULL, '' stays apart from it. Master
// joined k1..k3 with `is not distinct from`, which it can do neither with, so the join ran on (m, grain) alone and
// [removed when published: a note that named a real site or a private business detail]
const KEYS = 'k1n, k1v, k2n, k2v, k3n, k3v, k1, k2, k3';
// CVL-1046: a move's hour row keeps k3 = the hours from its FROM view's hour to its TO view's, and its readers
// (rollup-paths-sql.mjs, pages-sql.mjs pageDetailRollupSql) take the TO day as the report day of hour + k3 hours. A day
// row's hour is the local midnight, so the span there is the days on: 24 x (TO day - FROM day) + 12 hours from midnight,
// the TO day's midday whatever a clock change does to the hours between. Keeping the hours put a move from 23:56 to
// 00:02 on its FROM day, so a window's last day counted it.
const localDate = (h) => `(((${h}) at time zone 'UTC') at time zone $3)::date`;
const K3 = `case when r.grain = 'move'
    then (24 * (${localDate("r.hour + r.k3::int * interval '1 hour'")} - ${localDate('r.hour')}) + 12)::text else r.k3 end`;
export const DAY_BUILD_SQL = `with ms as (select unnest($2::timestamp[]) m),
h as (select ms.m, r.grain, r.k1 is null k1n, coalesce(r.k1, '') k1v, r.k2 is null k2n, coalesce(r.k2, '') k2v,
    q.k3 is null k3n, coalesce(q.k3, '') k3v, r.k1, r.k2, q.k3, r.n, r.m rm, r.ids, r.ids_cut, r.latest
  from ms join rollup_hour r on r.workspace_id = $1 and r.hour >= ms.m and r.hour < ${nextMidnight('ms.m', '$3')}
  cross join lateral (select ${K3} k3) q),
s as (select m, grain, ${KEYS}, sum(n) n, sum(rm) rm, bool_or(ids is not null) has_ids, bool_or(ids_cut) cut,
    jsonb_agg(latest) filter (where latest is not null) lat
  from h group by m, grain, ${KEYS}),
i as (select h.m, h.grain, ${KEYS.replace(/(\w+)/g, 'h.$1')}, array_agg(distinct x order by x) ids
  from h cross join lateral unnest(h.ids) x group by m, grain, ${KEYS})
insert into rollup_local_day (workspace_id, zone, grain, hour, k1, k2, k3, n, m, ids, ids_cut, latest)
select $1, $3, s.grain, s.m, s.k1, s.k2, s.k3, s.n, s.rm,
  case when s.has_ids then coalesce(i.ids, '{}'::bigint[]) end, coalesce(s.cut, false), ${LATEST('s.lat')}
from s left join i on i.m = s.m and i.grain = s.grain and i.k1n = s.k1n and i.k1v = s.k1v
  and i.k2n = s.k2n and i.k2v = s.k2v and i.k3n = s.k3n and i.k3v = s.k3v`;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * stays) and named in `timeouts`; the run carries on. 60 s, not the 30 s that twice the 14 Nov warm re-time of lever A
 * [removed when published: a note that named a real site or a private business detail]
 * and one cold read outweighs one warm sample (the Orch, 14 Nov).
 * [removed when published: a note that named a real site or a private business detail]
 * for 02:00–04:00 UTC and pages rollup_day_timeouts. Raise it if that pages.
 */
export const DAY_BUILD_TIMEOUT_MS = 60_000;
/** CVL-866: outside 02:00–04:00 UTC a site builds new days only when it is at most this many behind; history waits. */
export const DAY_CATCHUP_MAX_DAYS = 2;
/** CVL-866: marks read per run, oldest first; one built day of theirs is rebuilt, the rest wait for the next run. */
export const DAY_MARKS_MAX = 5000;
/** CVL-981: a rollup run's counts for the sites whose day marks pass did not run or left marked built days: the first
 *  20 by 8-character id as day_sites, and day_sites_more past that (no silent cap); nothing when there are none. */
export const daySitesCounts = (sites) => (!sites?.length ? {} : {
  day_sites: Object.fromEntries(sites.slice(0, 20).map(({ ws, ...c }) => [ws, c])),
  ...(sites.length > 20 ? { day_sites_more: sites.length - 20 } : {}),
});
/** CVL-981: site $1's marked built days in zone $2 (distinct local days below days_hi), after its marks pass. */
const MARKS_LEFT_SQL = `select count(distinct ${localMidnight('x.hour', '$2')})::int n from rollup_local_day_dirty x
  where x.workspace_id = $1 and x.hour < (select days_hi from rollup_local_day_state where workspace_id = $1 and zone = $2)`;
/**
 * CVL-839 P1a (0598): the writer's prune (rollup-writer.mjs finish, after HOURLY.PRUNE_SQL, cvl.rollup_prune on) forgets no
 * day, so these drop the day rows whose local day ends by its line and the marks of the hours it pruned. $1 the site,
 * [removed when published: a note that named a real site or a private business detail]
 */
const KEEP_LINE = `(${dayStart(`$2::date - ${ROLLUP_KEEP_DAYS}`)} at time zone 'UTC')`;
export const DAY_PRUNE_SQL = [
  `delete from rollup_local_day d where d.workspace_id = $1 and d.hour < ${KEEP_LINE}
    and (((((d.hour at time zone 'UTC') at time zone d.zone)::date + 1)::timestamp at time zone d.zone) at time zone 'UTC') <= ${KEEP_LINE}`,
  `delete from rollup_local_day_dirty where workspace_id = $1 and hour < ${KEEP_LINE}`,
];
/**
 * [removed when published: a note that named a real site or a private business detail]
 * rebuilt in the day): the "<site> <day>" pairs a rollup run named in day_timeout_days since the last 02:00 UTC. The
 * writer passes them to buildDays as `waiting`: a day too slow for DAY_BUILD_TIMEOUT_MS is not tried again every run, but
 * once per 02:00–04:00 UTC window (the set starts empty at 02:00 UTC).
 */
export const TIMED_OUT_DAYS_SQL = `select distinct d from job_runs, jsonb_array_elements_text(counts->'day_timeout_days') d
  where job = 'rollup' and ran_at >= $1::timestamptz and ran_at <= $2::timestamptz and counts ? 'day_timeout_days'`;
export async function timedOutDays(driver, now) {
  const since = new Date(now);
  since.setUTCHours(2, 0, 0, 0);
  if (since.getTime() > new Date(now).getTime()) since.setUTCDate(since.getUTCDate() - 1);
  return new Set((await driver.query(TIMED_OUT_DAYS_SQL, [since.toISOString(), new Date(now).toISOString()])).map((r) => r.d));
}
const isTimeout = (e) => e?.code === '57014' || /statement timeout/i.test(String(e?.message ?? ''));

/**
 * Build site `ws`'s day rows in `zone` (its report zone, whole-hour offsets): every local day that ended by the events
 * watermark and is new since days_hi, oldest first, at most `chunkDays` per transaction (days_hi moves with each), then
 * one built day with a marked hour, consuming that day's marks and those at or after days_hi among the first `maxMarks`
 * (REPEATABLE READ: marks and hours from one snapshot; a mark committed meanwhile stays). A new zone forgets the old days.
 * Stops at `deadline` (ms) or at a day past DAY_BUILD_TIMEOUT_MS; the next run carries on. `backfill` false (the writer,
 * outside 02:00–04:00 UTC): a site with no days in this zone, or more than DAY_CATCHUP_MAX_DAYS behind, builds no new
 * day. A day in `waiting` ("<site> <day>", timedOutDays) is not tried: no new days from it, and its marks stay.
 * Returns { built, rebuilt, timeouts } (timeouts: the local midnights of the days that ran past it).
 */
export async function buildDays(driver, ws, zone, { eventsWm, deadline = Infinity, chunkDays = 1, backfill = true, maxMarks = DAY_MARKS_MAX, waiting = new Set() } = {}) {
  // CVL-981: `skipped` names why the marks pass did not run ('site_deadline', 'busy'); `marksLeft` the marked built days
  // it left, counted only when it ran (no statement after a spent deadline or a lost lock).
  const out = { built: 0, rebuilt: 0, timeouts: [], skipped: null, marksLeft: null };
  if (!eventsWm) return out;
  // One builder per site at a time (two overlapping writer runs): a transaction that cannot take the lock does nothing.
  let busy = false;
  const tx = (fn, iso = false) => driver.transaction(async (t) => {
    if (iso) await t.exec('set transaction isolation level repeatable read');
    const [l] = await t.query(`select pg_try_advisory_xact_lock(hashtext('cvl_rollup_day'), hashtext($1)) ok`, [ws]);
    if (!l?.ok) {
      busy = true;
      return null;
    }
    await t.exec(`set local statement_timeout = '${DAY_BUILD_TIMEOUT_MS}ms'`);
    return fn(t);
  });
  // The last local midnight at or before the watermark's hour, and where the site's hours begin.
  const [b] = await driver.query(`select ${localMidnight(`date_trunc('hour', ($1::timestamptz at time zone 'UTC'))`, '$2')}::text hi,
      (select ${localMidnight('min(hour)', '$2')} from rollup_hour where workspace_id = $3 and hour > '-infinity'::timestamp)::text lo,
      (select zone from rollup_local_day_state where workspace_id = $3) zone, (select days_hi from rollup_local_day_state where workspace_id = $3)::text days_hi`,
    [eventsWm, zone, ws]);
  if (!b?.hi || !b.lo) return out;
  const built = b.zone === zone && b.days_hi;
  // Out of the window a site with no days starts nothing, not even its state row (whose existence starts the marks).
  if (!backfill && !built) return out;
  const from = built ? b.days_hi : b.lo;
  // The state row first, in its own committed transaction (#2386 review): 0572's triggers mark a site's changed hours only
  // once it exists, so a change committed after it is marked, and one committed before it is read by the build below.
  if (b.zone !== zone) {
    await tx(async (t) => {
      await t.exec('delete from rollup_local_day where workspace_id = $1', [ws]);
      await t.exec(`insert into rollup_local_day_state (workspace_id, zone, days_hi) values ($1, $2, null)
        on conflict (workspace_id) do update set zone = excluded.zone, days_hi = null, built_at = null`, [ws, zone]);
    });
  }
  // New days, oldest first: the local midnights in [from, hi), from local dates (a DST day keeps its own length).
  const [c] = await driver.query(`select array(select ((d::timestamp at time zone $2) at time zone 'UTC')::text
      from generate_series(((($1::timestamp at time zone 'UTC') at time zone $2))::date,
        ((($3::timestamp at time zone 'UTC') at time zone $2))::date - 1, interval '1 day') d order by 1) ms`, [from, zone, b.hi]);
  const fresh = c?.ms ?? [];
  // In the day, only a site a day or two behind builds; history waits for the window.
  const due = (backfill || fresh.length <= DAY_CATCHUP_MAX_DAYS) && !waiting.has(`${ws} ${fresh[0]}`) ? fresh : [];
  for (let k = 0; k < due.length && Date.now() < deadline && !busy; k += chunkDays) {
    const ms = due.slice(k, k + chunkDays);
    const upto = due[k + chunkDays] ?? b.hi;
    try {
      await tx(async (t) => {
        await t.exec(DAY_DELETE_SQL, [ws, ms, zone]);
        await t.exec(DAY_BUILD_SQL, [ws, ms, zone]);
        await t.exec('update rollup_local_day_state set days_hi = $2, built_at = now() where workspace_id = $1 and zone = $3', [ws, upto, zone]);
      });
    } catch (e) {
      if (!isTimeout(e)) throw e;
      out.timeouts.push(ms[0]);
      return out;
    }
    if (!busy) out.built += ms.length;
  }
  if (Date.now() >= deadline || busy) {
    out.skipped = busy ? 'busy' : 'site_deadline';
    return out;
  }
  // One built day with a marked hour a run: rebuilt from its hours; its marks and those at or after days_hi consumed.
  let day = null;
  try {
    await tx(async (t) => {
      const marks = await t.query(`select x.id, ${localMidnight('x.hour', '$2')}::text m from rollup_local_day_dirty x
        where x.workspace_id = $1 order by x.id limit $3`, [ws, zone, maxMarks]);
      if (!marks.length) return;
      const [st] = await t.query('select days_hi::text days_hi from rollup_local_day_state where workspace_id = $1 and zone = $2', [ws, zone]);
      const below = (m) => st?.days_hi && Date.parse(`${m}Z`) < Date.parse(`${st.days_hi}Z`);
      day = marks.find((x) => below(x.m) && !waiting.has(`${ws} ${x.m}`))?.m ?? null;
      if (day) {
        await t.exec(DAY_DELETE_SQL, [ws, [day], zone]);
        await t.exec(DAY_BUILD_SQL, [ws, [day], zone]);
      }
      await t.exec('delete from rollup_local_day_dirty where id = any ($1::bigint[])', [marks.filter((x) => !below(x.m) || x.m === day).map((x) => x.id)]);
      if (day) out.rebuilt += 1;
    }, true);
  } catch (e) {
    if (!isTimeout(e)) throw e;
    // CVL-918 S2: "<site> marks" (a timeout before a day was chosen) is deliberately not honoured by `waiting`: these
    // statements are cheap, so a timeout here means the database stalled, not that the site's pass is slow. The next run
    // tries again; it still counts in day_timeouts, so a lasting stall pages rollup_day_timeouts after two runs.
    out.timeouts.push(day ?? 'marks');
    return out;
  }
  if (busy) {
    out.skipped = 'busy';
    return out;
  }
  out.marksLeft = (await driver.query(MARKS_LEFT_SQL, [ws, zone]))[0]?.n ?? 0;
  return out;
}

