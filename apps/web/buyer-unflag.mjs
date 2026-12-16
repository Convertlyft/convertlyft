// CVL-1016 history correction (owner Q82 "Yes, all stored visits", Q83 "use the correction's count", 27 Nov 2026).
//
// Part A (#2706, fleet live 2026-11-26T18:48Z) clears likely_bot whenever a visit is written as converted (a purchase),
// so a visit that bought is never set aside as a likely bot. Visits stored before it keep the flag. This puts them right:
//
//   1. FIND. Per site, from its purchase events, not from sessions (no read of the whole table, none by last activity):
//      the purchase stage's mapped event keys, their events on idx_events_v2_ws_key_time over all history, then each
//      event's visit by primary key, kept when it is converted AND likely_bot. A visit stored converted through a key
//      mapped to the purchase stage in the past but not now is not found (that would need a scan of sessions).
//   2. SPLIT. Visits STARTED before the boundary are the ones to correct; those started at or after it are part A's
//      proof (expected 0). The caller stops, writing nothing, on any visit after the boundary.
//   3. WRITE. One transaction per site: likely_bot = false and nothing else, re-checked (converted AND likely_bot,
//      started before the boundary), and in the same statement each visit's UTC start day is marked in
//      rollup_daily_dirty, as idle-bots, pile-up and the CVL-498 backfill do. The daily UTC rollups consume the marks.
//      workspace_stats follows through 0482's trigger.
// [removed when published: a note that named a real site or a private business detail]
//      an event of one of its visits arrives), so the affected days are re-derived with the writer's own deriveDays: no
//      rebuild of the site is asked for.
//   correctSite does 3 and 4 in ONE transaction under the writer's site lock (Orch, 27 Nov: no flag change without its
//   redo in the same run); correctByDay calls it once per visit day (Orch, 4 Dec), so the writer's lock is held for one
//   day at a time, and writeAndRedo defers 0622's stats trigger, so the site's workspace_stats row is held at the commit
//   only, never through the redo (CVA-281: ingest's new visits waited on it). A day that cannot be redone now
//   (redoRefusal: building, held, rebuild pending, rule differs, another zone; or 0622's trigger missing) is skipped
//   WHOLE: nothing written, the reason returned, left for a later run. A site with no stored rollups is written (its
//   reads are live: nothing to redo). Days after sessions_through are left to the writer.
//   5. RESTORE. The same, with likely_bot = true back on exactly the saved rows.
// Click maps (rollup_heat_hour) keep leaving these visits' clicks out until an events-side rebuild: the redo is the
// session side (visit totals) only.
import { ROLLUP_TZ } from './rollup-core-sql.mjs';
import { redoGuard, writeAndRedo } from './rollup-day-redo.mjs';
export { redoVisitDays } from './rollup-day-redo.mjs';

export const CLICK_MAP_NOTE = 'Click maps keep leaving out these visits\' clicks until an events-side rebuild: the redo covers visit totals only.';

/** Part A on the whole fleet (web 18:33Z; the Railway jobs that also write visits at 18:48Z). */
export const BOUNDARY = '2026-11-26T18:48:00Z';
/** Two runs never write at once (an advisory lock held by each write's own transaction). */
export const LOCK_KEY = 1_016_001;
const TIMEOUT = "set local statement_timeout = '60s'";

/** Every site, oldest first, less `except`. The owner ruled every site in, alike (Q82, and 27 Nov 03:37Z for one more). */
export const SITES_SQL = `select id::text id from workspaces where not (id::text = any($1::text[])) order by created_at, id`;

/** $1 site, $2 boundary: its converted visits still flagged, found from its purchase events. */
export const FLAGGED_BUYERS_SQL = `with pst as (
    select s.id stage_id from funnels f join stages s on s.funnel_id = f.id
     where f.workspace_id = $1 and f.kind = 'stage_model' and s.key = 'purchase' order by s.position, s.id limit 1
  ), keys as (
    select m.event_key, p.stage_id from event_mappings m join pst p on p.stage_id = m.stage_id where m.workspace_id = $1
  ), buys as (
    select distinct e.session_id from keys k
      join lateral (select x.session_id from events_v2 x
                     where x.workspace_id = $1 and x.event_key = k.event_key and x.stage_id = k.stage_id
                       and x.session_id is not null offset 0) e on true
  )
  select s.session_id, s.started_at >= $2::timestamptz as after,
         to_char((s.started_at at time zone 'UTC')::date, 'YYYY-MM-DD') utc_day,
         to_char((s.started_at at time zone '${ROLLUP_TZ}')::date, 'YYYY-MM-DD') visit_day
    from buys b join sessions s on s.workspace_id = $1 and s.session_id = b.session_id
   where s.converted and s.likely_bot
   order by s.started_at, s.session_id`;

/** CVL-994 B6 (owner, "past only, protect edits"): a visit holding a workbench likely_bot edit that is not undone (0615)
 *  keeps it; the flag is touched again once the edit is undone. */
const NOT_HELD = `not exists (select 1 from operator.workbench_edit_active h
     where h.workspace_id = s.workspace_id and h.session_id = s.session_id and h.field = 'likely_bot')`;

/** $1 site, $2 session ids, $3 boundary: clear the flag, re-checked, and mark the UTC start days in one statement. */
export const UNFLAG_SQL = `with u as (
    update sessions s set likely_bot = false
      from unnest($2::text[]) v(session_id)
     where s.workspace_id = $1 and s.session_id = v.session_id
       and s.converted and s.likely_bot and s.started_at < $3::timestamptz and ${NOT_HELD}
    returning s.workspace_id, s.started_at),
  d as (
    insert into rollup_daily_dirty (workspace_id, day)
    select distinct workspace_id, (started_at at time zone 'UTC')::date from u
    on conflict (workspace_id, day) do update set marked_at = clock_timestamp())
  select count(*)::int n from u`;

/** The restore: the flag back on exactly the saved rows, and the same marks. */
export const REFLAG_SQL = `with u as (
    update sessions s set likely_bot = true
      from unnest($2::text[]) v(session_id)
     where s.workspace_id = $1 and s.session_id = v.session_id and not s.likely_bot and ${NOT_HELD}
    returning s.workspace_id, s.started_at),
  d as (
    insert into rollup_daily_dirty (workspace_id, day)
    select distinct workspace_id, (started_at at time zone 'UTC')::date from u
    on conflict (workspace_id, day) do update set marked_at = clock_timestamp())
  select count(*)::int n from u`;

/** The visit days ($2) of a site's given sessions, for a restore. */
export const VISIT_DAYS_SQL = `select distinct to_char((started_at at time zone '${ROLLUP_TZ}')::date, 'YYYY-MM-DD') d
  from sessions where workspace_id = $1 and session_id = any($2::text[]) order by 1`;

export async function buyerSites(driver, { except = [] } = {}) {
  return (await driver.query(SITES_SQL, [except])).map((r) => r.id);
}

/** One site's flagged buyers, split at the boundary. */
export async function flaggedBuyers(driver, ws, boundary = BOUNDARY) {
  const rows = await driver.transaction(async (tx) => { await tx.exec(TIMEOUT); return tx.query(FLAGGED_BUYERS_SQL, [ws, boundary]); });
  const before = rows.filter((r) => !r.after);
  return { before, after: rows.filter((r) => r.after), visitDays: [...new Set(before.map((r) => r.visit_day))].sort() };
}

async function write(driver, sql, ws, ids, extra) {
  return driver.transaction(async (tx) => {
    await tx.exec(TIMEOUT);
    const [lock] = await tx.query('select pg_try_advisory_xact_lock($1) ok', [LOCK_KEY]);
    if (!lock?.ok) return null;
    return (await tx.query(sql, [ws, ids, ...extra]))[0].n;
  });
}

/** Clears the flag on these visits (null: another run holds the lock). */
export const unflagBuyers = (driver, ws, ids, boundary = BOUNDARY) => write(driver, UNFLAG_SQL, ws, ids, [boundary]);
/** The restore of unflagBuyers (null: another run holds the lock). */
export const reflagBuyers = (driver, ws, ids) => write(driver, REFLAG_SQL, ws, ids, []);
export async function visitDaysOf(driver, ws, ids) {
  return (await driver.query(VISIT_DAYS_SQL, [ws, ids])).map((r) => r.d);
}

/** The count's per-site verdict, read only: 'will write', or 'will skip: <reason>'. */
export async function siteVerdict(driver, ws) {
  const { refused } = await redoGuard(driver, ws);
  return refused && refused !== 'no rollups' ? `will skip: ${refused}` : 'will write';
}

/**
 * One site: the flag cleared (or, restore, set back) AND its visit days redone, in one transaction under the writer's
 * site lock (writeAndRedo), or nothing at all. -> { refused, written, redone, open, dayMs, lockMs }: refused names why
 * nothing was written ('locked': another run of this correction holds LOCK_KEY). Throws 'busy: <id>' if the writer's
 * lock stayed busy.
 */
export async function correctSite(driver, ws, ids, { boundary = BOUNDARY, restore = false, lockOpts = {} } = {}) {
  const r = await writeAndRedo(driver, ws, async (tx) => {
    await tx.exec(TIMEOUT);
    const [lock] = await tx.query('select pg_try_advisory_xact_lock($1) ok', [LOCK_KEY]);
    if (!lock?.ok) throw new Error('locked: another run of the correction');
    const days = (await tx.query(VISIT_DAYS_SQL, [ws, ids])).map((x) => x.d);
    const written = (await tx.query(restore ? REFLAG_SQL : UNFLAG_SQL, restore ? [ws, ids] : [ws, ids, boundary]))[0].n;
    return { days, written };
  }, lockOpts).catch((e) => {
    if (String(e?.message ?? '').startsWith('locked:')) return { refused: 'locked', wrote: null, redone: [], open: [], dayMs: {} };
    throw e;
  });
  return { refused: r.refused, written: r.wrote?.written ?? 0, redone: r.redone, open: r.open, dayMs: r.dayMs, lockMs: r.lockMs ?? null };
}

/**
 * One site, ONE TRANSACTION PER VISIT DAY (Orch, 4 Dec, after the 02:47Z apply: one transaction for all of the biggest
 * site's days would hold the writer's site lock for minutes). Each day is a correctSite of that day's visits, so it
 * clears (or, restore, sets back) that day's flags and redoes that day, or does nothing; the writer folds between days.
 *   rows     [{ session_id, visit_day }] (flaggedBuyers' rows, or an undo file's). Rows with no visit_day (an undo
 *            file written before this) go in one transaction together, as before.
 *   before   async (day, ids): before that day's transaction (the CLI: the window check and that day's undo rows).
 *   after    (result): after it, with { day, ids, refused, written, redone, open, dayMs, lockMs }.
 * The writer's lock busy for every try refuses that day ('busy', nothing written) and the next day is tried; another run
 * of the correction holding the lock ('locked') stops the site. A throw (a statement failing) rolls that day back and
 * stops the site: the days before it stay corrected, the days after it are not tried. -> the results, in day order.
 */
export async function correctByDay(driver, ws, rows, { boundary = BOUNDARY, restore = false, lockOpts = {}, before = async (_day, _ids) => {}, after = (_r) => {} } = {}) {
  const byDay = new Map();
  for (const r of rows) byDay.set(r.visit_day ?? null, [...(byDay.get(r.visit_day ?? null) ?? []), r.session_id]);
  const out = [];
  for (const [day, ids] of [...byDay].sort(([a], [b]) => String(a).localeCompare(String(b)))) {
    await before(day, ids);
    const r = await correctSite(driver, ws, ids, { boundary, restore, lockOpts }).catch((e) => {
      if (String(e?.message ?? '').startsWith('busy:')) return { refused: 'busy', written: 0, redone: [], open: [], dayMs: {}, lockMs: null };
      throw e;
    });
    out.push({ day, ids, ...r });
    after(out.at(-1));
    if (r.refused === 'locked') break;
  }
  return out;
}
