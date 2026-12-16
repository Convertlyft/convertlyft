// CVL-1048 past relabel (owner Q118, 30 Nov 2026: "relabel the past correctly"). #2731 makes ingest set a visit's
// `crashed` and `had_exception` only through an error the Errors room keeps (packages/db/src/error-owner.ts isSetAside:
// owners ours, browser and network are set aside). Visits stored before it keep the old flags. This puts them right:
//
// [removed when published: a note that named a real site or a private business detail]
//      idx_sessions_ws_started, and each visit's own `exception` events on idx_ws_session. An event is KEPT when it has
//      no issue fingerprint (ingest could not classify it, and #2731 still counts it), or its issue's stored owner, by
//      #2731's own lookup (storedOwnerSql: an own visit's 'own:' prefix stripped, a merged issue by its target)
//      (issue_groups.owner, which follows the owner's own corrections in the room; Orch ruling 30 Nov) is not in the
//      set-aside list the caller passes: SET_ASIDE_OWNERS and storedOwnerSql themselves, never copies
//      (scripts/relabel-error-share.ts passes both).
//   2. RULE, #2731's: crashed = a kept event the page did not handle (properties.mechanism.handled = false);
//      had_exception = a kept event that is not internal. A flag only ever goes true -> false.
//   3. ONLY WHAT THE RULE CHANGE EXPLAINS. A visit is written only when its stored flags equal what the OLD rule gives
//      from the same events (every exception counted) and the new rule clears one. A visit with no exception event left
//      (its month's events dropped) is `no_events`; one whose stored flags the old rule does not give is `unexplained`.
//      Both are counted and left as they are.
//   4. WRITE AND REDO, one day per transaction under the rollup writer's site lock (rollup-day-redo.mjs writeAndRedo, as
//      CVL-1028): the flags, re-checked against the values read; each visit's UTC start day marked in rollup_daily_dirty
//      (the daily tables: rollup_daily_paths carries crashes) and in wb_visitor_day_dirty (the workbench's had_error);
// [removed when published: a note that named a real site or a private business detail]
//      is asked for. A day after the site's sessions_through is left to the writer, which derives it from the rows.
//   5. RESTORE: the saved values back on exactly the rows written, the same marks and redo.
import { ROLLUP_TZ, dayStart } from './rollup-core-sql.mjs';
import { redoGuard, writeAndRedo } from './rollup-day-redo.mjs';
import { HOURLY, STATE_SQL } from './rollup-write-sql.mjs';

/** Two runs never write at once (an advisory lock taken by each day's own transaction). */
export const LOCK_KEY = 1_048_001;
/** Never read or written by this correction (Orch, 30 Nov). */
export const REFUSED_SITE = 'cb6b50ba';
const TIMEOUT = "set local statement_timeout = '60s'";
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A dry-run read in its own READ ONLY transaction with the 60 s cap: SET LOCAL, never a session setting (on the
 *  pooler a session setting stays on the pooled backend for the next client, CVA-60). */
export async function readOnly(driver, fn) {
  return driver.transaction(async (t) => {
    await t.exec('set transaction read only');
    await t.exec(TIMEOUT);
    return fn(t);
  });
}

/** The site's rollup state (STATE_SQL, as the writer reads it), read only. */
export async function siteState(driver, ws) {
  return (await readOnly(driver, (t) => t.query(STATE_SQL, [ws])))[0] ?? null;
}

/** Every site, oldest first, less `except` and the refused one. */
export const SITES_SQL = `select id::text id from workspaces
  where id::text not like '${REFUSED_SITE}%' and not (id::text = any($1::text[])) order by created_at, id`;

/* [removed when published: a note that named a real site or a private business detail] */
export const FIRST_DAY_SQL = `select to_char((started_at at time zone '${ROLLUP_TZ}')::date, 'YYYY-MM-DD') d
  from sessions where workspace_id = $1 order by started_at limit 1`;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * `ownerOf(ws, fp)` is the stored-owner lookup the caller passes: #2731's storedOwnerSql (error-owner.ts), the one ingest
 * uses (an 'own:' prefix stripped, a merged issue going by its target), a scalar subquery that is NULL with no issue row.
 * An event with a fingerprint and no issue row is KEPT here, as an unclassified one: ingest's fallback, the classifier
 * at arrival, is not stored on the event and cannot run in SQL. The dry run counts the visits that could differ
 * (`no_issue`: their flags would change if those events were set aside).
 */
export const daySql = (ownerOf) => `with b as (
    select s.session_id, s.started_at, s.crashed, s.had_exception from sessions s
     where s.workspace_id = $1 and (s.crashed or s.had_exception)
       and s.started_at >= ${dayStart('$2::date')} and s.started_at < ${dayStart('$2::date + 1')}
  ), x as (
    select b.session_id, count(e.unhandled)::int n,
           coalesce(bool_or(e.unhandled), false) old_crashed, coalesce(bool_or(not e.internal), false) old_had,
           coalesce(bool_or(e.unhandled and e.kept), false) new_crashed, coalesce(bool_or(e.kept and not e.internal), false) new_had,
           coalesce(bool_or(e.unhandled and e.kept and not e.no_issue), false) wide_crashed,
           coalesce(bool_or(e.kept and not e.no_issue and not e.internal), false) wide_had
      from b left join lateral (
        select y.internal, y.unhandled, (y.fp is not null and y.owner is null) no_issue,
               (y.fp is null or y.owner is null or not (y.owner = any($3::text[]))) kept
          from (select ev.is_internal internal, coalesce((ev.properties->'mechanism'->'handled') = 'false'::jsonb, false) unhandled,
                       ev.issue_fingerprint fp, ${ownerOf('$1', 'ev.issue_fingerprint')} owner
                  from events_v2 ev
                 where ev.workspace_id = $1 and ev.session_id = b.session_id and ev.event_key = 'exception'
                   and ev.received_at >= b.started_at - interval '1 day') y) e on true
     group by b.session_id)
  select b.session_id, b.crashed, b.had_exception, x.n, x.old_crashed, x.old_had, x.new_crashed rule_crashed, x.new_had rule_had,
         x.wide_crashed, x.wide_had,
         b.crashed and x.new_crashed new_crashed, b.had_exception and x.new_had new_had,
         to_char((b.started_at at time zone 'UTC')::date, 'YYYY-MM-DD') utc_day
    from b join x using (session_id) order by b.started_at, b.session_id`;

/** $1 site, $2 ids, $3 from crashed, $4 from had, $5 to crashed, $6 to had: set, re-checked, and the UTC days marked. */
export const SET_SQL = `with u as (
    update sessions s set crashed = v.tc, had_exception = v.th
      from unnest($2::text[], $3::boolean[], $4::boolean[], $5::boolean[], $6::boolean[]) v(session_id, fc, fh, tc, th)
     where s.workspace_id = $1 and s.session_id = v.session_id and s.crashed = v.fc and s.had_exception = v.fh
    returning s.workspace_id, (s.started_at at time zone 'UTC')::date utc_day),
  d as (
    insert into rollup_daily_dirty (workspace_id, day) select distinct workspace_id, utc_day from u
    on conflict (workspace_id, day) do update set marked_at = clock_timestamp()),
  w as (insert into wb_visitor_day_dirty (workspace_id, day) select distinct workspace_id, utc_day from u)
  select count(*)::int n from u`;

/** One visit's verdict from a daySql row: 'same' when its flags already are the rule's (a visit a run already wrote
 *  reads 'same' again, so a read after the apply shows what is left: 0 changes, unexplained as before). */
export function verdict(r) {
  if (r.n === 0) return 'no_events';
  if (r.crashed === r.rule_crashed && r.had_exception === r.rule_had) return 'same';
  return r.crashed !== r.old_crashed || r.had_exception !== r.old_had ? 'unexplained' : 'change';
}

const refuseSite = (ws) => {
  if (String(ws).startsWith(REFUSED_SITE)) throw new Error('error-share relabel: that site is refused by this correction');
};
/** The caller's rule inputs, checked: { setAside: SET_ASIDE_OWNERS, ownerOf: storedOwnerSql } (error-owner.ts). */
const ruleOf = (rule) => {
  const { setAside, ownerOf } = rule ?? {};
  if (!Array.isArray(setAside) || setAside.length === 0) throw new Error('error-share relabel: the set-aside owners are required');
  if (typeof ownerOf !== 'function') throw new Error('error-share relabel: the stored-owner lookup is required');
  return { setAside: [...setAside], sql: daySql(ownerOf) };
};

/** @param {{ except?: string[] }} [opts] */
export async function relabelSites(driver, opts = {}) {
  const { except = [] } = opts;
  return (await readOnly(driver, (t) => t.query(SITES_SQL, [except]))).map((r) => r.id);
}

/* [removed when published: a note that named a real site or a private business detail] */
export async function siteDays(driver, ws, today) {
  const [r] = await readOnly(driver, (t) => t.query(FIRST_DAY_SQL, [ws]));
  if (!r) return [];
  const out = [];
  for (let t = Date.parse(`${today}T00:00:00Z`); t >= Date.parse(`${r.d}T00:00:00Z`); t -= 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** One day, read only: { rows (to change), counts }. */
/** @param {{ setAside: readonly string[], ownerOf: (ws: string, fp: string) => string }} rule */
export async function readDay(driver, ws, day, rule, tx = null) {
  if (!ISO_DAY.test(day)) throw new Error('error-share relabel: days are YYYY-MM-DD');
  refuseSite(ws);
  const { setAside, sql } = ruleOf(rule);
  const run = async (t) => { await t.exec(TIMEOUT); return t.query(sql, [ws, day, setAside]); };
  const all = tx ? await run(tx) : await readOnly(driver, run);
  const counts = { flagged: all.length, change: 0, crashed_cleared: 0, had_cleared: 0, no_events: 0, unexplained: 0, same: 0, no_issue: 0 };
  const rows = [];
  for (const r of all) {
    const v = verdict(r);
    counts[v]++;
    // The visits an event with no issue row decides: their result if those events were set aside instead of kept.
    if ((v === 'change' || v === 'same') && ((r.crashed && r.wide_crashed) !== (v === 'change' ? r.new_crashed : r.crashed)
      || (r.had_exception && r.wide_had) !== (v === 'change' ? r.new_had : r.had_exception))) counts.no_issue++;
    if (v !== 'change') continue;
    if (r.crashed && !r.new_crashed) counts.crashed_cleared++;
    if (r.had_exception && !r.new_had) counts.had_cleared++;
    rows.push({ session_id: r.session_id, crashed: r.crashed, had_exception: r.had_exception, to_crashed: r.new_crashed, to_had: r.new_had, utc_day: r.utc_day });
  }
  return { rows, counts };
}

const setRows = (tx, ws, rows, back) => tx.query(SET_SQL, [ws, rows.map((r) => r.session_id),
  rows.map((r) => (back ? r.to_crashed : r.crashed)), rows.map((r) => (back ? r.to_had : r.had_exception)),
  rows.map((r) => (back ? r.crashed : r.to_crashed)), rows.map((r) => (back ? r.had_exception : r.to_had))]);

const takeLock = async (tx) => {
  const [lock] = await tx.query('select pg_try_advisory_xact_lock($1) ok', [LOCK_KEY]);
  if (!lock?.ok) throw new Error('locked: another run of the correction');
};

/**
 * [removed when published: a note that named a real site or a private business detail]
 * the writer's site lock, or nothing. `allow(n)` may refuse the day's n changes (the run's --max-changes): false writes
 * nothing. -> { refused, counts, written, redone, open, dayMs, lockMs }. refused: 'locked' | 'max' | redoRefusal's reason.
 * Throws 'busy: <id>' when the writer's lock stayed busy; anything else rolls the day back and is thrown.
 */
/** @param {{ save?: (rows: Array<Record<string, unknown>>) => unknown, allow?: (n: number) => boolean, lockOpts?: object }} [opts] */
export async function correctDay(driver, ws, day, rule, opts = {}) {
  const { save = () => {}, allow = () => true, lockOpts = {} } = opts;
  refuseSite(ws);
  let counts = null;
  const r = await writeAndRedo(driver, ws, async (tx) => {
    await takeLock(tx);
    const read = await readDay(driver, ws, day, rule, tx);
    counts = read.counts;
    if (!read.rows.length) return { days: [], written: 0 };
    if (!allow(read.rows.length)) throw new Error('max: the day would pass --max-changes');
    await save(read.rows);
    const [{ n }] = await setRows(tx, ws, read.rows, false);
    return { days: [day], written: n };
  }, lockOpts).catch((e) => {
    const m = String(e?.message ?? '');
    if (m.startsWith('locked:')) return { refused: 'locked', wrote: null, redone: [], open: [], dayMs: {} };
    if (m.startsWith('max:')) return { refused: 'max', wrote: null, redone: [], open: [], dayMs: {} };
    throw e;
  });
  return { refused: r.refused, counts, written: r.wrote?.written ?? 0, redone: r.redone, open: r.open, dayMs: r.dayMs, lockMs: r.lockMs ?? null };
}

/* [removed when published: a note that named a real site or a private business detail] */
export async function restoreDay(driver, ws, day, rows, lockOpts = {}) {
  refuseSite(ws);
  const r = await writeAndRedo(driver, ws, async (tx) => {
    await tx.exec(TIMEOUT);
    await takeLock(tx);
    const [{ n }] = await setRows(tx, ws, rows, true);
    return { days: [day], written: n };
  }, lockOpts).catch((e) => {
    if (String(e?.message ?? '').startsWith('locked:')) return { refused: 'locked', wrote: null, redone: [], open: [], dayMs: {} };
    throw e;
  });
  return { refused: r.refused, written: r.wrote?.written ?? 0, redone: r.redone, open: r.open, dayMs: r.dayMs, lockMs: r.lockMs ?? null };
}

/* [removed when published: a note that named a real site or a private business detail]
 *  clear statements (HOURLY.SESSION_DAYS_CLEAR_SQL) as counts, so the count is of exactly what deriveDays replaces. */
export async function redoRows(driver, ws, days) {
  const counts = HOURLY.SESSION_DAYS_CLEAR_SQL.map((q) => q.replace(/^\s*delete from/i, 'select count(*)::int n from'));
  if (counts.some((q) => !q.startsWith('select count(*)::int n from'))) throw new Error('error-share relabel: a clear statement is not a delete');
  return readOnly(driver, async (t) => {
    let n = 0;
    for (const d of days) {
      if (!ISO_DAY.test(d)) throw new Error('error-share relabel: days are YYYY-MM-DD');
      const prev = new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
      for (const q of counts) n += (await t.query(q, [ws, prev, d]))[0].n;
    }
    return n;
  });
}

/** The dry run's per-site verdict, read only: 'will write', or 'will skip: <reason>'. */
export async function siteVerdict(driver, ws) {
  const { refused } = await readOnly(driver, (t) => redoGuard(t, ws));
  return refused && refused !== 'no rollups' ? `will skip: ${refused}` : 'will write';
}
