// D2 (SPEED-SCALE-BUILD track D, audit #8): the three daily rollups, plain tables (0302) that took
// the materialized views' names in D4 (0303), kept by the rollup writer instead of pg_cron's hourly
// full REFRESH.
//
// Same grain as the views: UTC days carrying count(distinct), so a day is deleted and derived
// whole, never added to. Per site, ONE transaction under its own advisory lock:
//   1. the days from min(today, the watermark's day) onward — every event received since the
//      last run lands there, the late ones included (the watermark trails the clock by 5 minutes,
//      as the writer's own does, so an insert committed after the last run is still ahead of it).
//      Yesterday too on every tick until 01:00 UTC, then on the site's first successful run of each
//      hour and its first at or after 04:40, so the 06:00 digest reads it complete to 04:40 — but
//      never in the quiet window, 04:45–06:30 UTC in whole minutes (owner: no heavy work then),
//      resuming with the first run from 06:31 (CVL-442 S8: an insert committed more than 5 minutes
//      late is counted within the hour, or after the window). A run that was busy, failed or never
//      came does not move the watermark, so the next one makes it up. Today is derived on every
//      tick, the quiet window included; nothing else is in it, and the watermark waits there, so
//      the first run from 06:31 catches up from it;
//   2. any older UTC start day of a visit an event received in (watermark, now − 5 min] belongs
//      to — a late event changes its visit's is_internal, converted, crashed, engaged_ms. Not
//      looked for in the quiet window, whose events the first run after it looks at;
//   3. any older day marked in rollup_daily_dirty (a visitor merge, a history rewrite, an operator's
//      reclassification), and the marks it read are consumed. Outside 02:00–04:00 UTC only the
//      7 days before the window: an older mark waits for the off-peak run, which takes the oldest
//      30 per run, so none starves; in the quiet window none before the window at all (S8);
//   4. the watermark moves to now − 5 minutes.
// A site with no watermark is derived whole.
import { ARCHIVE_LOOK_DAYS, keysCte, keysOf } from './rollup-core-sql.mjs';
import { STORED_CHANNEL } from './channel-sql.mjs';

const LAG = 5 * 60_000;
const DAY = 86_400_000;
const HOUR = 3_600_000;
/** Marked days a daytime run re-derives: the 7 before the window (owner default, CVL-442 S8). */
const DAYTIME_MARK_DAYS = 7;
/** Marked days an off-peak run re-derives at most; the rest go to the next tick (S8). */
const OFFPEAK_MARK_DAYS = 30;

/** The UTC start of date expression `d`. */
const utcStart = (d) => `((${d})::date::timestamp at time zone 'UTC')`;

export const MV_LOCK_SQL = `select pg_try_advisory_xact_lock(hashtextextended('cvl-rollup-daily:' || $1::text, 0)) ok`;

export const MV_STATE_SQL = `select to_char(through at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') through
  from rollup_daily_state where workspace_id = $1`;

export const MV_SAVE_SQL = `insert into rollup_daily_state as s (workspace_id, through, updated_at) values ($1, $2::timestamptz, now())
  on conflict (workspace_id) do update set through = excluded.through, updated_at = now()`;

/** Forget the days in [$2, $3). */
export const MV_CLEAR_SQL = [
  `delete from rollup_daily_events where workspace_id = $1 and day >= $2::date and day < $3::date`,
  `delete from rollup_daily_stage_visitors where workspace_id = $1 and day >= $2::date and day < $3::date`,
  `delete from rollup_daily_paths where workspace_id = $1 and day >= $2::date and day < $3::date`,
];

/**
 * Both event views' rows for the days in [$2, $3), from one read of events_v2 by (workspace_id,
 * received_at) (0304's index). The SQL of 0016's two views, but for the window. Not the key skip scan:
 * the window is every event of the site in whole days, which the key index returns in event_key order,
 * [removed when published: a note that named a real site or a private business detail]
 */
export const MV_EVENTS_SQL = `with
e as materialized (select workspace_id, (received_at at time zone 'UTC')::date as day, event_key, visitor_id, session_id,
    funnel_id, stage_id
  from events_v2 where workspace_id = $1
    and received_at >= ${utcStart('$2')} and received_at < ${utcStart('$3')} and not is_internal),
st as (
  insert into rollup_daily_stage_visitors (workspace_id, funnel_id, stage_id, day, visitors)
  select workspace_id, funnel_id, stage_id, day, count(distinct visitor_id)::int
  from e where stage_id is not null group by 1, 2, 3, 4
  returning 1)
insert into rollup_daily_events (workspace_id, day, event_key, events, visitors, sessions)
select workspace_id, day, event_key, count(*)::int, count(distinct visitor_id)::int, count(distinct session_id)::int
from e group by 1, 2, 3`;

/** 0034's view for the days in [$2, $3), over idx_sessions_ws_started. */
export const MV_PATHS_SQL = `insert into rollup_daily_paths
  (workspace_id, day, path, channel, sessions, engaged_ms_total, conversions, crashes)
select workspace_id, (started_at at time zone 'UTC')::date as day, entry_path as path, coalesce(${STORED_CHANNEL}, 'unknown') as channel,
  count(*)::int, coalesce(sum(engaged_ms), 0)::bigint, count(*) filter (where converted)::int, count(*) filter (where crashed)::int
from sessions
where workspace_id = $1 and started_at >= ${utcStart('$2')} and started_at < ${utcStart('$3')}
  and not is_internal and is_visit and not likely_bot and entry_path is not null
group by 1, 2, 3, 4`;

/**
 * The UTC start days before $4 of the visits that events received in ($2, $3] belong to — internal
 * events too, since one is what latches a visit internal. DIRTY_DAYS_SQL's shape, in UTC.
 *
 * ASSUMPTION: an event's insert, and its session's update, commit within 5 minutes of its
 * received_at (ingest stamps received_at in the same short transaction). The watermark trails the
 * clock by that much, so an event committed later than that, on a visit that started before the
 * window, is not seen here; its day is put right by a rollup_daily_dirty mark, or by a rebuild.
 */
export const MV_SESSION_DAYS_SQL = `with recursive ${keysCte('sk', '$2::timestamptz')}
select distinct to_char((ss.started_at at time zone 'UTC')::date, 'YYYY-MM-DD') d from sessions ss
where ss.workspace_id = $1 and ss.started_at < ${utcStart('$4')}
  and ss.session_id = any(array(select distinct e.session_id from events_v2 e
    where e.workspace_id = $1 and e.event_key = any(${keysOf('sk')})
      and e.received_at > $2::timestamptz and e.received_at <= $3::timestamptz and e.session_id is not null))
order by 1`;

export const MV_DIRTY_SQL = `select to_char(day, 'YYYY-MM-DD') d, marked_at::text m from rollup_daily_dirty where workspace_id = $1 order by day`;
/** A mark is consumed only as it was read: one a merge re-marked meanwhile stays for the next run. */
export const MV_CONSUME_SQL = `delete from rollup_daily_dirty where workspace_id = $1 and day = $2::date and marked_at = $3::timestamptz`;
/**
 * CVL-994 (0606): with the runtime flag wb_visitor_day_marks on, the consume also hands the day to the workbench job's
 * queue, in the same statement, so a mark is never lost and never passed on twice. Never capped: a dropped mark would be
 * lost for good. The job does the work, outside this writer's budget. Off (the default, and before 0606 is applied) the
 * consume is MV_CONSUME_SQL, untouched. Off in one step: set the flag's enabled false.
 */
export const MV_CONSUME_FAN_SQL = `with gone as (
  delete from rollup_daily_dirty where workspace_id = $1 and day = $2::date and marked_at = $3::timestamptz returning workspace_id, day)
insert into wb_visitor_day_dirty (workspace_id, day) select workspace_id, day from gone`;
export const WB_MARKS_FLAG = 'wb_visitor_day_marks';
/** The consume for this site's marks: read once per site per run, only when there are marks. The flag counts only once
 *  0606's queue exists, so a flag set early cannot make every consume fail (and the daily tables stall). */
const consumeSql = async (tx, marks) => (marks.length && (await tx.query(`select enabled and to_regclass('public.wb_visitor_day_dirty') is not null as on
  from runtime_flags where name = $1`, [WB_MARKS_FLAG]))[0]?.on === true ? MV_CONSUME_FAN_SQL : MV_CONSUME_SQL);

const utcDay = (t) => new Date(t).toISOString().slice(0, 10);
const addDays = (d, n) => utcDay(Date.parse(`${d}T00:00:00Z`) + n * DAY);
const offPeak = (t) => { const h = new Date(t).getUTCHours(); return h >= 2 && h < 4; };
/** The UTC minute of day. Whole minutes: prod's clock is the database's now(), a cron tick lands at :00.x seconds. */
const minuteOf = (t) => Math.floor((t % DAY) / 60_000);
const QUIET_FROM = 4 * 60 + 45;
const QUIET_UNTIL = 6 * 60 + 31;
/** S8, owner rule: no heavy work 04:45–06:30 UTC — no day older than the window is derived then. */
const quiet = (t) => minuteOf(t) >= QUIET_FROM && minuteOf(t) < QUIET_UNTIL;

/**
 * S8: whether the run at `now` re-derives yesterday, given the site's last successful run at `last`
 * (both ms). Never in the quiet window. Otherwise: before 01:00 always; after it when no run has yet
 * this hour, none since 04:40, or none since the quiet window ended (06:31). Every such first run did
 * re-derive it, so "no run since" is "no re-derive since".
 */
function rebuildsYesterday(last, now) {
  if (quiet(now)) return false;
  const midnight = now - (now % DAY);
  const at = (m) => midnight + m * 60_000;
  return now < at(60) || last < now - (now % HOUR) || (last < at(4 * 60 + 40) && now >= at(4 * 60 + 40))
    || (last < at(QUIET_UNTIL) && now >= at(QUIET_UNTIL));
}

async function derive(tx, ws, lo, hi) {
  for (const q of MV_CLEAR_SQL) await tx.exec(q, [ws, lo, hi]);
  await tx.exec(MV_EVENTS_SQL, [ws, lo, hi]);
  await tx.exec(MV_PATHS_SQL, [ws, lo, hi]);
}

/**
 * CVL-582 S17c GATE 6 (review #1836 r3): once a month of a site's events is dropped (archived), rollup_daily_events
 * and rollup_daily_stage_visitors are all Postgres keeps of it. A derive clears the days it covers and rebuilds them
 * from events_v2, which holds nothing for that month any more, so those two are derived only over the live ranges:
 * [lo, hi) minus the dropped months (UTC months, as events_v2's partitions and these days are). rollup_daily_paths is
 * built from `sessions`, which a drop leaves, so a dropped month's paths are still re-derived (review of #2025: a bot
 * flag, an erase or a channel-rule change reaches them as it reaches every other month). lo / hi are YYYY-MM-DD or
 * ±infinity; months are YYYY-MM-01.
 */
export function liveRanges(lo, hi, dropped) {
  const out = [];
  let at = lo;
  for (const m of [...dropped].sort()) {
    const end = addMonth(m);
    if (end <= at || m >= hi) continue;
    if (m > at) out.push([at, m]);
    at = end;
  }
  if (at < hi) out.push([at, hi]);
  return out;
}
const addMonth = (m) => { const d = new Date(`${m}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 10); };

/** The dropped months of [lo, hi), each clipped to the range: the days only the paths are re-derived for. */
function droppedParts(lo, hi, dropped) {
  return dropped.map((m) => [m > lo ? m : lo, addMonth(m) < hi ? addMonth(m) : hi]).filter(([a, b]) => a < b);
}

/** Derive [lo, hi): everything over the live ranges, the paths alone over a dropped month's days. */
async function deriveKeeping(tx, ws, lo, hi, dropped) {
  for (const [a, b] of liveRanges(lo, hi, dropped)) await derive(tx, ws, a, b);
  for (const [a, b] of droppedParts(lo, hi, dropped)) {
    await tx.exec(MV_CLEAR_SQL[2], [ws, a, b]);
    await tx.exec(MV_PATHS_SQL, [ws, a, b]);
  }
}

/** The site's dropped months, read only when a derive reaches back further than any month can be dropped (a year). */
async function droppedMonths(tx, ws, earliest, now) {
  if (earliest !== '-infinity' && earliest >= addDays(utcDay(now), -ARCHIVE_LOOK_DAYS)) return [];
  if (!(await tx.query(`select to_regclass('public.events_archive_months') is not null as ok`))[0]?.ok) return [];
  return (await tx.query(`select to_char(month, 'YYYY-MM-DD') m from events_archive_months
    where workspace_id = $1 and state = 'dropped' order by month`, [ws])).map((r) => r.m);
}

/**
 * CVL-484: re-derive ONLY rollup_daily_paths for one site's UTC days [lo, hi), in one transaction under the same lock
 * the daily refresh takes (so the two never overlap). The other daily tables are left alone. The flip of
 * CVL_CHANNEL_THIS_VISIT changes what a path row's channel means; scripts/rederive-daily-paths.ts walks every site day by
 * day off-peak with this. Returns 'busy' when the refresh holds the site.
 */
export async function rederivePathsDays(driver, ws, lo, hi) {
  return driver.transaction(async (tx) => {
    const [lock] = await tx.query(MV_LOCK_SQL, [ws]);
    if (!lock?.ok) return 'busy';
    // GATE 6 (review of #2025): paths come from `sessions`, which a dropped month keeps, so every day re-derives.
    await tx.exec(MV_CLEAR_SQL[2], [ws, lo, hi]);
    await tx.exec(MV_PATHS_SQL, [ws, lo, hi]);
    return 'ok';
  });
}

/**
 * Bring one site's three tables up to `now` (ms). Returns 'busy' when another writer holds the
 * site, otherwise the number of days re-derived outside the window.
 */
export async function refreshDailyTables(driver, ws, now) {
  return driver.transaction(async (tx) => {
    const [lock] = await tx.query(MV_LOCK_SQL, [ws]);
    if (!lock?.ok) return 'busy';
    const [state] = await tx.query(MV_STATE_SQL, [ws]);
    const through = new Date(now - LAG).toISOString();
    if (!state) {
      // The marks are read before the derive: one landing during it is for the next run.
      const marks = await tx.query(MV_DIRTY_SQL, [ws]);
      // GATE 6: every day there is; a dropped month's events tables are kept, its paths re-derived.
      await deriveKeeping(tx, ws, '-infinity', 'infinity', await droppedMonths(tx, ws, '-infinity', now));
      const consume = await consumeSql(tx, marks);
      for (const { d, m } of marks) await tx.exec(consume, [ws, d, m]);
      await tx.exec(MV_SAVE_SQL, [ws, through]);
      return 0;
    }
    const from = addDays(utcDay(now), rebuildsYesterday(Date.parse(state.through) + LAG, now) ? -1 : 0);
    const wmDay = utcDay(Date.parse(state.through));
    // Quiet: today only, no late-visit probe (events_v2), and the watermark is held, so the first run from 06:31
    // looks at every event received meanwhile (catching up a site that was days behind, too). That no late day is
    // lost rests on the probe's own assumption (MV_SESSION_DAYS_SQL): an insert commits within 5 minutes of its
    // received_at, which the held watermark's 5-minute lag still covers.
    const q = quiet(now);
    const lo = q ? from : (wmDay < from ? wmDay : from);
    const old = new Set(q ? [] : (await tx.query(MV_SESSION_DAYS_SQL, [ws, state.through, through, lo])).map((r) => r.d));
    // An older mark waits, unconsumed, for 02–04 UTC, which takes the oldest 30 per run (MV_DIRTY_SQL is in
    // ascending day order), so a steady stream of new marks cannot starve them; every older mark waits out the
    // quiet window. The window's own days are derived anyway.
    const all = await tx.query(MV_DIRTY_SQL, [ws]);
    const floor = offPeak(now) ? '' : addDays(lo, -DAYTIME_MARK_DAYS);
    const older = q ? [] : all.filter(({ d }) => d < lo && d >= floor).slice(0, OFFPEAK_MARK_DAYS);
    const marks = [...older, ...all.filter(({ d }) => d >= lo)];
    for (const { d } of marks) if (d < lo) old.add(d);
    // GATE 6: a late day or a mark in a dropped month keeps its events tables (all that is left) and re-derives its paths.
    const dropped = await droppedMonths(tx, ws, [lo, ...old].sort()[0], now);
    await deriveKeeping(tx, ws, lo, 'infinity', dropped);
    for (const d of old) await deriveKeeping(tx, ws, d, addDays(d, 1), dropped);
    const consume = await consumeSql(tx, marks);
    for (const { d, m } of marks) await tx.exec(consume, [ws, d, m]);
    if (!q) await tx.exec(MV_SAVE_SQL, [ws, through]);
    return old.size;
  });
}

/**
 * Fixtures and the dev seed (D3): what the hourly REFRESH did for them, before D4 and after it.
 * Refreshes whichever of the three is still a materialized view, then derives every site's tables
 * whole. Not for production: it re-reads all of history.
 */
export async function refreshDailyRollupsAll(driver) {
  if (process.env.NODE_ENV === 'production') throw new Error('refreshDailyRollupsAll is for tests and the dev seed, never production');
  const views = await driver.query(`select matviewname v from pg_matviews where schemaname = 'public'
    and matviewname in ('rollup_daily_events', 'rollup_daily_stage_visitors', 'rollup_daily_paths') order by 1`);
  for (const { v } of views) await driver.exec(`refresh materialized view ${v}`);
  await driver.exec('delete from rollup_daily_state');
  for (const { id } of await driver.query('select id from workspaces order by id')) await refreshDailyTables(driver, id, Date.now());
}
