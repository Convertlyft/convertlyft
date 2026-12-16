// [removed when published: a note that named a real site or a private business detail]
// five-minute job (scripts/errors-snapshot-cron.ts) and stored in errors_room_snapshot (0492), so the room's 7 and 30
// [removed when published: a note that named a real site or a private business detail]
//
// Per site: big (rollup-read.mjs BIG_SITE_DAY_EVENTS) and readable from the rollups for the window, each of the room's
// windows ending today in the site's report zone is read as the rollup read would read it, in one REPEATABLE READ
// transaction per window under the site's advisory lock, and upserted. Today and 7 days are rebuilt every run (read for
// 15 minutes), 30 days every 15 (read for 30), the other ranges hourly (read for 75); a due window with no error event
// received since its counts were worked out (computed_at, less the slack) is only re-dated, for an hour from
// computed_at. An answer the rollups could only estimate is not stored (the room reads it as it does today). A small
// site keeps none. Plain .mjs so the job and the tests share it.
import { ERRORS_SNAP_BUILD_SQL, ERRORS_SNAP_SLACK, mergesSql } from './errors-sql.mjs';
import { tailBoundLiteral } from './page-types-sql.mjs';
import { zoned } from './report-tz-sql.mjs';
import { ROLLUP_READ_STATE_SQL, rollupWhyNot } from './rollup-read.mjs';

export const JOB_ERRORS_SNAPSHOT = 'errors-snapshot';
const DAY = 86_400_000;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const span = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY) + 1;

/**
 * How often a window is rebuilt and how long it is read for, by tier: every run (read for three missed runs), every 15
 * minutes, every hour (each read for one missed rebuild and a quarter of an hour). The owner's ruling: prod is not to
 * be kept busy, so only today and 7 days cost every run.
 */
export const TIERS = { hot: { everyMs: 0, maxAgeMin: 15 }, warm: { everyMs: 15 * 60_000, maxAgeMin: 30 },
  cool: { everyMs: 60 * 60_000, maxAgeMin: 75 } };
const ORDER = ['hot', 'warm', 'cool'];
/** The room's ranges (src/dashboard/internals/data/calendar.js): days, days before today they end, tier. */
const RANGES = [[1, 0, 'hot'], [1, 1, 'cool'], [7, 0, 'hot'], [14, 0, 'cool'], [30, 0, 'warm'], [60, 0, 'cool']];

/**
 * The [from, to, tier] the dashboard sends for each range on a site whose first day is `first` (its created_at in its
 * report zone, summary-sql.mjs firstDayOf), clamped to that day as calendar.js windowOf clamps them, without repeats:
 * a young site's 14, 30 and 60 days and "Since <first day>" are one window, in the most frequent tier of the ranges.
 * ponytail: "Since" is stored while the site is at most 60 days old; an older site's reads live (its cost grows with
 * the site's age).
 */
export const snapshotWindows = (today, first) => {
  const days = Math.max(1, span(first, today));
  const out = new Map();
  for (const [n, back, tier] of [...RANGES, ...(days <= 60 ? [[days, 0, 'cool']] : [])]) {
    const end = Math.max(0, days - 1 - back);
    const w = [addDays(first, Math.max(0, end - n + 1)), addDays(first, end)];
    const key = w.join();
    const was = out.get(key)?.[2];
    out.set(key, [...w, was && ORDER.indexOf(was) < ORDER.indexOf(tier) ? was : tier]);
  }
  return [...out.values()];
};

/** `now`'s calendar day in `zone`. */
const todayIn = (zone, now) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
  .format(new Date(now));

const ZONE_SQL = `select z.tz, (w.created_at at time zone z.tz)::date::text first
  from workspaces w cross join lateral (select coalesce(w.report_timezone, 'Asia/Dubai') tz) z where w.id = $1`;
const LIST_SQL = `select workspace_id::text ws from rollup_state where status = 'ready' order by 1`;
const STORED_SQL = `select from_day::text f, to_day::text t, extract(epoch from built_at) * 1000 as built_ms from errors_room_snapshot
  where workspace_id = $1`;
/**
 * Re-date a stored window when nothing could have changed it: no error event received since its counts were worked out
 * (less the slack, idx_events_v2_ws_key_time), worked out within the hour (the visits' own figures move without an
 * error), and the same grouping. Check and stamp are one statement, so an event cannot land between them. No row: build.
 */
/** The stored window `s` was built under the site's grouping as it is now: the room's own test (ERRORS_SNAP_FRESH_SQL). */
const SAME_MERGES = `s.merges = ${mergesSql(`s.computed_at - ${ERRORS_SNAP_SLACK}`, "select x->>'fp' from jsonb_array_elements(s.stats) x")}`;
const TOUCH_SQL = `update errors_room_snapshot s set built_at = now()
  where s.workspace_id = $1 and s.from_day = $2::date and s.to_day = $3::date
    and s.computed_at > now() - interval '1 hour' and ${SAME_MERGES}
    and not exists (select 1 from events_v2 e where e.workspace_id = $1 and e.event_key = any (array['exception', 'resource_error'])
      and e.received_at > s.computed_at - ${ERRORS_SNAP_SLACK})
  returning 1 as ok`;
/**
 * CVL-917: whether a stored window the room can still read is under today's grouping. One that is not (a counted merge
 * after its build, mostly: the 16 Nov sampler named nothing else) reads live until it is rebuilt, so it is due now
 * [removed when published: a note that named a real site or a private business detail]
 */
const SAME_GROUPING_SQL = `select 1 as ok from errors_room_snapshot s
  where s.workspace_id = $1 and s.from_day = $2::date and s.to_day = $3::date and ${SAME_MERGES}`;
/** One builder per site at a time: a second (a manual run beside the job) skips it. */
const LOCK_SQL = `select pg_try_advisory_xact_lock(hashtext('errors_room_snapshot'), hashtext($1)) as ok`;
/** A built window; computed_at is the build transaction's start, the moment its counts are as of. */
const UPSERT_SQL = `insert into errors_room_snapshot (workspace_id, from_day, to_day, built_at, computed_at, stats, max_age_min, merges)
  values ($1, $2::date, $3::date, now(), now(), $4::jsonb, $5, $6)
  on conflict (workspace_id, from_day, to_day) do update set built_at = excluded.built_at, computed_at = excluded.computed_at,
    stats = excluded.stats, max_age_min = excluded.max_age_min, merges = excluded.merges`;
/** Every stored window of the site but $2 (a json array of [from, to]): yesterday's windows, or a site no longer big. */
const PRUNE_SQL = `delete from errors_room_snapshot s where s.workspace_id = $1
  and not exists (select 1 from json_array_elements($2::json) k where (k->>0)::date = s.from_day and (k->>1)::date = s.to_day)`;
/** A window's statement may run this long, and never past the run's deadline. */
const WINDOW_MAX_MS = 120_000;
const isTimeout = (err) => err?.code === '57014' || /statement timeout/.test(String(err?.message ?? ''));

/** 'built', 'busy' (another builder holds the site), or 'skip' (no longer big, or not readable from the rollups). */
async function buildWindow(driver, ws, from, to, tier, ms) {
  return driver.transaction(async (tx) => {
    await tx.exec('set transaction isolation level repeatable read');
    if (!(await tx.query(LOCK_SQL, [ws]))[0]?.ok) return 'busy';
    // The same ceiling the room's read runs under (rollup-read.mjs READS errors).
    await tx.exec(`set local work_mem = '64MB'`);
    await tx.exec(`set local statement_timeout = '${Math.round(ms)}ms'`);
    const [z] = await tx.query(ZONE_SQL, [ws]);
    const zone = z?.tz ?? 'Asia/Dubai';
    const [s] = await tx.query(zoned(ROLLUP_READ_STATE_SQL, zone), [ws]);
    if (!s?.big || rollupWhyNot('errors', s, zone, [ws, from, to])) return 'skip';
    const sql = zoned(ERRORS_SNAP_BUILD_SQL, zone).split('(select w from st)').join(tailBoundLiteral(s.w));
    const [row] = await tx.query(sql, [ws, from, to, s.w, s.sthru]);
    if (row?.estimated != null) return 'skip';
    await tx.exec(UPSERT_SQL, [ws, from, to, JSON.stringify(row?.stats ?? []), TIERS[tier].maxAgeMin,
      row?.merges ?? '']);
    return 'built';
  });
}

/**
 * Build the due windows of each ready site (or `workspaces`), as of `now` (ms), starting none after `deadline` (ms), by
 * their tier (TIERS); a due window nothing could have changed is re-dated (TOUCH_SQL). One failed window is
 * reported and the others still build. A window left for the deadline, cut short by it, busy, or failed keeps its last
 * stored answer, which ages out of the read (max_age_min); a small site's windows are pruned.
 * Resolves to { built: [{ ws, from, to }], failed: [{ ws, from, to, error }], skipped, touched }.
 * @param {any} driver
 * @param {{ now?: number, workspaces?: string[], deadline?: number }} [opts]
 */
export async function buildErrorSnapshots(driver, opts = {}) {
  const { now = Date.now(), workspaces, deadline = Infinity } = opts;
  const ids = workspaces ?? (await driver.query(LIST_SQL)).map((r) => r.ws);
  const built = [];
  const failed = [];
  let skipped = 0;
  let touched = 0;
  for (const ws of ids) {
    const [z] = await driver.query(ZONE_SQL, [ws]);
    if (!z) continue;
    const kept = [];
    const [s] = await driver.query(zoned(ROLLUP_READ_STATE_SQL, z.tz), [ws]);
    const stored = new Map((s?.big ? await driver.query(STORED_SQL, [ws]) : []).map((r) => [`${r.f},${r.t}`, Number(r.built_ms)]));
    for (const [from, to, tier] of s?.big ? snapshotWindows(todayIn(z.tz, now), z.first) : []) {
      const last = stored.get(`${from},${to}`);
      const left = deadline - Date.now();
      if (left < 1_000 || (last != null && Date.now() - last < TIERS[tier].everyMs
        && (await driver.query(SAME_GROUPING_SQL, [ws, from, to])).length > 0)) {
        if (left < 1_000) skipped += 1;
        kept.push([from, to]);
        continue;
      }
      try {
        // Nothing that could change it since its counts were worked out: the stored answer stands (TOUCH_SQL).
        if (last != null && (await driver.query(TOUCH_SQL, [ws, from, to])).length) {
          touched += 1;
          kept.push([from, to]);
          continue;
        }
        const out = await buildWindow(driver, ws, from, to, tier, Math.min(WINDOW_MAX_MS, left));
        if (out === 'built') built.push({ ws, from, to });
        if (out === 'busy') skipped += 1;
        if (out !== 'skip') kept.push([from, to]);
      } catch (err) {
        kept.push([from, to]);
        // Cut short by the run's deadline, not by its own ceiling: left for the next run, not a failure.
        if (isTimeout(err) && left < WINDOW_MAX_MS) skipped += 1;
        else failed.push({ ws, from, to, error: String(err?.message ?? err) });
      }
    }
    await driver.exec(PRUNE_SQL, [ws, JSON.stringify(kept)]);
  }
  return { built, failed, skipped, touched };
}

/**
 * The job's run (scripts/errors-snapshot-cron.ts): its job_runs outcome, counts and detail. Before 0492 is applied it
 * says so instead of failing every site. A window skipped for the deadline or a busy site is not a failure.
 * @param {any} driver
 * @param {number} deadline
 */
export async function snapshotRun(driver, deadline) {
  const [t] = await driver.query(`select to_regclass('public.errors_room_snapshot') is not null as ok`);
  if (!t?.ok) return { outcome: 'failed', counts: {}, detail: 'errors_room_snapshot is missing (0492 not applied)' };
  const out = await buildErrorSnapshots(driver, { deadline });
  const counts = { windows_built: out.built.length, windows_failed: out.failed.length, windows_skipped: out.skipped,
    windows_touched: out.touched };
  if (!out.failed.length) return { outcome: 'ok', counts };
  return { outcome: 'failed', counts,
    detail: out.failed.slice(0, 3).map((x) => `${x.ws.slice(0, 8)} ${x.from}..${x.to} ${x.error}`).join('; ') };
}
