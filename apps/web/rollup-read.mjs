// Rollups, PR 2: the dashboard reads served from them (the hourly tables since K4, grouped into report-zone days)
// (docs/design/app-audit-2026-09-30/ROLLUPS-DESIGN.md §2.3, §3, §4).
//
// CVL_ROLLUP_READS names the reads that may use them, comma-separated, out of
//   summary, analytics, paths, heatmap-pages, live
// UNSET: DEFAULT_ROLLUP_READS below, every one of them (CVL-388 QA-099: the Railway insight job had no such variable,
// [removed when published: a note that named a real site or a private business detail]
// '' or a name not here: exactly what it names, so a service or a test can still turn them off.
//
// A named read runs in ONE `begin isolation level repeatable read read only`:
//   1. the site's rollup_state;
//   2. ready, in this code's zone and rule versions (a writer on other code reads
//      as not ready), and a window the parity gate covers: the rollup read, with
//      W (and sessions_through or heatmap_wm) bound as parameters so the planner
//      sees them;
//   3. otherwise the raw read, the very statement the route ran before.
// The payload is the raw one, byte for byte. A null `estimated` is dropped. A
// read the rollups can only ESTIMATE (a bottom-k sketch was cut, D1) is answered
// raw instead, in the same snapshot: no screen can say "about N · estimated" yet,
// and a bare estimate would read as a count.
import { DAY_MARKED_SQL, dayWindow, rollupDayOn, withDayRows } from './rollup-day.mjs';
import { HEATMAP_META_SQL, PATHS_SQL } from './explore-sql.mjs';
import { PAGE_DETAIL_ROLLUP_SQL, PAGE_DETAIL_SQL, PAGES_ROLLUP_SQL, PAGES_SQL } from './pages-sql.mjs';
import { ANALYTICS_SQL, LIVE_SQL, SUMMARY_SQL } from './live-sql.mjs';
import {
  ANALYTICS_ROLLUP_SQL, HEATMAP_META_ROLLUP_SQL, LIVE_EVENTS_ROLLUP_SQL, PATHS_ROLLUP_SQL, eventsVersionOk,
  ROLLUP_TZ, SUMMARY_ROLLUP_SQL, sessionsVersionOk,
} from './rollup-sql.mjs';
import { zoned } from './report-tz-sql.mjs';
import { tailBoundLiteral } from './page-types-sql.mjs';
import {
  ERRORS_ROOM_SQL, ERRORS_ROWS_SQL, ERRORS_SNAP_FRESH_SQL, errorsRoomRollupSql, errorsRowsRollupSql, errorsRoomSnapSql,
  errorsRowsSnapSql,
} from './errors-sql.mjs';
import { SESSIONS_DID_SQL, sessionsDidRollupSql } from './sessions-sql.mjs';
import { ROLLUP_EVENTS_V_389, ROLLUP_SESSIONS_V_389 } from './rollup-write-sql.mjs';
import { ROLLUP_KEEP_DAYS, asComparisonRefusal, hasDroppedMonth, hourAligned, refuseArchived } from './rollup-core-sql.mjs';

/**
 * Parity holds only where the raw tables still hold every row the rollups do: events_v2
 * detaches months older than 12 (R5), and the writer prunes rollups at ROLLUP_KEEP_DAYS (731, D13a). A read
 * reaching further back than this many days (today included) reads raw.
 */
export const ROLLUP_READ_MAX_DAYS = 366;
/* [removed when published: a note that named a real site or a private business detail] */
const SESSIONS_BEHIND = 2;

/** LIVE_SQL with its events count from the rollups ($2 = events_wm); every other figure is LIVE_SQL's own. */
export const LIVE_ROLLUP_SQL = `select l.visitors, l.sessions, l.conversions, l.paid, l.direct, l.mobile, l.desktop, l.channels, l.devices, r.events, l.at, l.now
  from (${LIVE_SQL}) l cross join (${LIVE_EVENTS_ROLLUP_SQL}) r`;

/** The state a read is pinned to. Text, not Date: a timestamptz round-trips exactly. */
/**
 * [removed when published: a note that named a real site or a private business detail]
 * parity uses for "large" (scripts/rollup-parity-cron.ts MAX_DAY_EVENTS) — cannot be read raw in the time box.
 */
export const BIG_SITE_DAY_EVENTS = 20_000;

export const ROLLUP_READ_STATE_SQL = `select status, tz, events_v, sessions_v, held_since is not null held,
    events_wm::text w, sessions_through::text sthru, heatmap_wm::text hw,
    (select coalesce(sum(r.n), 0) > ${BIG_SITE_DAY_EVENTS} from rollup_hour r where r.workspace_id = $1 and r.grain = 'key'
      and r.hour >= (now() at time zone 'UTC') - interval '1 day') big
  from rollup_state where workspace_id = $1`;

const DAY_MS = 86_400_000;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const span = (from, to) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;
/**
 * [from, to] in order, ending by `today`, and its earliest day read (`first`) no older than the
 * cap — the windows the parity gate compares. `today` is the WRITER's (sessions_through + 2): the
 * [removed when published: a note that named a real site or a private business detail]
 * run reads raw, and no clock but the database's decides what the rollups cover.
 */
const inCap = (first, from, to, today, cap = ROLLUP_READ_MAX_DAYS) =>
  from <= to && to <= today && first >= addDays(today, -(cap - 1));

/**
 * Per read: the raw statement, its rollup twin, the watermarks the twin takes after the raw
 * parameters, and whether the raw parameters' window lies inside the cap.
 */
/** CVL-388 FLIP 2: a site rebuilt with the V389 grains (rollup-v389-grains.mjs). */
const v389 = (s) => s.events_v === ROLLUP_EVENTS_V_389 && s.sessions_v === ROLLUP_SESSIONS_V_389;
const READS = {
  // [ws, user, owner, from, to]; it also reads the period before its window (summary-sql.mjs).
  summary: { raw: SUMMARY_SQL, roll: SUMMARY_ROLLUP_SQL, marks: (s) => [s.w, s.sthru],
    covers: (p, today, cap) => inCap(addDays(p[3], -span(p[3], p[4])), p[3], p[4], today, cap) },
  // [removed when published: a note that named a real site or a private business detail]
  // (`estimated` names them, and the rooms and tools say "about N", estimated) — the raw read cannot finish in time.
  analytics: { raw: ANALYTICS_SQL, roll: ANALYTICS_ROLLUP_SQL, marks: (s) => [s.w, s.sthru],
    covers: (p, today, cap) => inCap(p[1], p[1], p[2], today, cap), estimatesOnBigSite: true },
  paths: { raw: PATHS_SQL, roll: PATHS_ROLLUP_SQL, marks: (s) => [s.w, s.sthru],
    covers: (p, today, cap) => inCap(p[1], p[1], p[2], today, cap) },
  // CVL-388 S15b: Traffic › Pages, [ws, from, to], on the same grains as /paths (no flip needed).
  // CVL-846 S2: `nestloop: false` (B1) — see readRolledUp.
  pages: { raw: PAGES_SQL, roll: PAGES_ROLLUP_SQL, marks: (s) => [s.w, s.sthru], nestloop: false,
    covers: (p, today, cap) => inCap(p[1], p[1], p[2], today, cap) },
  // [ws, from, to, path]: one page's detail, the same grains plus `move`.
  'page-detail': { raw: PAGE_DETAIL_SQL, roll: PAGE_DETAIL_ROLLUP_SQL, marks: (s) => [s.w, s.sthru], nestloop: false,
    covers: (p, today, cap) => inCap(p[1], p[1], p[2], today, cap) },
  // No dates: every point ever (heatmap_all is never pruned).
  'heatmap-pages': { raw: HEATMAP_META_SQL, roll: HEATMAP_META_ROLLUP_SQL, marks: (s) => [s.hw],
    covers: (p, today, cap) => p[1] == null || inCap(p[1], p[1], p[2], today, cap) },
  live: { raw: LIVE_SQL, roll: LIVE_ROLLUP_SQL, marks: (s) => [s.w], covers: () => true },
  // CVL-388 S20-2: the Errors room and its next page — [ws, from, to] (+ lane, group, offset), dates nullable (all
  // time). Only on a site rebuilt with the flip-2 grains (`need`): an older build has no `issue` rows.
  // [removed when published: a note that named a real site or a private business detail]
  // ~97 MB: a 60 MB sort, 37 MB of materialized CTE). 64 MB keeps the CTE in memory at a lower per-node ceiling.
  errors: { raw: ERRORS_ROOM_SQL, roll: errorsRoomRollupSql('params'), marks: (s) => [s.w, s.sthru], need: v389,
    covers: (p, today, cap) => p[1] == null || inCap(p[1], p[1], p[2], today, cap), workMem: '64MB', snap: errorsRoomSnapSql, snapFresh: ERRORS_SNAP_FRESH_SQL },
  'errors-rows': { raw: ERRORS_ROWS_SQL, roll: errorsRowsRollupSql('params'), marks: (s) => [s.w, s.sthru], need: v389,
    covers: (p, today, cap) => p[1] == null || inCap(p[1], p[1], p[2], today, cap), workMem: '64MB', snap: errorsRowsSnapSql, snapFresh: ERRORS_SNAP_FRESH_SQL },
  // CVL-388 QA-098: Recordings' "what they did" counts, [ws, from, to]; only on a site rebuilt with the flip-2 grain
  // `key_sessions` (`need`): an older build has no such rows.
  'sessions-did': { raw: SESSIONS_DID_SQL, roll: sessionsDidRollupSql('params'), marks: (s) => [s.w, s.sthru], need: v389,
    covers: (p, today, cap) => inCap(p[1], p[1], p[2], today, cap) },
};

/** The reads served from the rollups when CVL_ROLLUP_READS is unset (local and tests). Vercel prod sets its own list
 *  (pages and page-detail since 2026-11-08, CVL-852; sessions-did, errors and errors-rows too). */
export const DEFAULT_ROLLUP_READS = 'summary,analytics,paths,pages,page-detail,heatmap-pages,live';

/** Whether CVL_ROLLUP_READS (unset: DEFAULT_ROLLUP_READS) names `name`, one of the reads above. */
export function rollupReadOn(name, value = process.env.CVL_ROLLUP_READS ?? DEFAULT_ROLLUP_READS) {
  return Object.hasOwn(READS, name) && String(value ?? '').split(',').some((n) => n.trim() === name);
}

/**
 * Ready, and built by the rules this code reads with (the writer's zone and versions), for a site whose report
 * zone the hourly rows divide into days (K4: hourAligned). Any report zone with whole-hour offsets reads them.
 */
const ready = (s, zone) => s?.status === 'ready' && s.tz === ROLLUP_TZ && hourAligned(zone) && s.sthru != null
  // CVL-485: a site held for a moved rule (rollup-writer.mjs) is read on its stored versions until its night rebuild.
  && ((eventsVersionOk(s.events_v) && sessionsVersionOk(s.sessions_v)) || s.held === true);

/**
 * `name`'s read for `params` (the raw read's own parameters), inside `snapshot` — a function
 * that runs its callback in one REPEATABLE READ READ ONLY transaction, handing it
 * q(sql, params) → rows. Resolves to the first row, as the raw read returns it. `zone` is the site's report zone
 * (K2): every statement runs with it in place, and the hourly rollups are grouped into its days (K4).
 */
const TAIL_W = '(select w from st)';
const TAIL_HW = '(select hw from st)';
/** CVL-838: the reads with a date window that can take day rows, and whether 0572 is applied. */
const DAY_READS = new Set(['summary', 'analytics', 'paths', 'pages', 'page-detail', 'errors', 'errors-rows', 'sessions-did']);
const DAY_TABLE_SQL = `select to_regclass('public.rollup_local_day_state') is not null as ok`;
const SNAP_TABLE_SQL = `select to_regclass('public.errors_room_snapshot') is not null as ok`;

/** CVL-468: what a failed read was doing, for its error report: never a person's data, only ids, days and flags. */
const DATE_PARAM = /^\d{4}-\d{2}-\d{2}$/;
export function readContext(params, s, variant, reason) {
  const [from = null, to = null] = params.filter((p) => typeof p === 'string' && DATE_PARAM.test(p));
  return {
    ws: params[0], from, to, variant, reason, status: s?.status ?? null, big: s?.big ?? null,
    v388: process.env.CVL_ROLLUP_V388 ?? null, reads: process.env.CVL_ROLLUP_READS ?? 'default',
  };
}
/**
 * [removed when published: a note that named a real site or a private business detail]
 * (snapshot / rollup / rollup-day / raw), why the rollups were not read (fallback; 'marked': a day read the site's marked
 * built day sent to the hours), and its ms. Null for a small site.
 */
export const readServedLine = (route, info, ms) => (info?.big ? { metric: 'read.served', route, ws: info.ws, from: info.from,
  to: info.to, variant: info.variant, fallback: info.reason, ms } : null);
const why = (r, s, zone, params) => !s ? 'no_state' : s.status !== 'ready' ? 'building' : !ready(s, zone) ? 'rules'
  : r.need && !r.need(s) ? 'grains' : !r.covers(params, addDays(s.sthru, SESSIONS_BEHIND)) ? 'window' : null;

/** Why `name` cannot be read from the rollups for `params` on state `s` (null: it can). */
export const rollupWhyNot = (name, s, zone, params) => why(READS[name], s, zone, params);

/**
 * `info` (CVL-873 2a), when given, is filled on success with the read's context, as a failure carries it.
 * @param {Record<string, unknown> | null} [info]
 */
export function readRolledUp(snapshot, name, params, zone, info = null, { evenMarked = false } = {}) {
  const r = READS[name];
  let s;
  let variant = 'state';
  let reason = null;
  return snapshot(async (run) => {
    const q = (sql, p) => run(zoned(sql, zone), p);
    [s] = await q(ROLLUP_READ_STATE_SQL, [params[0]]);
    // CVL-486: SET LOCAL ends with this READ ONLY transaction, so a pooled connection never keeps it (CVA-60).
    if (r.workMem) await run(`set local work_mem = '${r.workMem}'`);
    reason = why(r, s, zone, params);
    // CVL-582 S17c (owner B2): past the cap a read goes raw, but a site with a dropped month has nothing raw for it:
    // its rollups (kept ROLLUP_KEEP_DAYS, D13a) are the only copy, so a window inside them reads them. No parity
    // there, as nothing raw is left to compare. Before 0521 is applied there is no registry: raw, as before.
    if (reason === 'window' && r.covers(params, addDays(s.sthru, SESSIONS_BEHIND), ROLLUP_KEEP_DAYS)
      && (await hasDroppedMonth(run, params[0]))) reason = null;
    // [removed when published: a note that named a real site or a private business detail]
    // (errors-snapshot.mjs), when they are fresh; otherwise the rollup read below, as before.
    // Before 0492 is applied the table is not there, and naming it would end this transaction: read live.
    if (!reason && r.snap && s.big && params[1] != null
      && (await run(SNAP_TABLE_SQL))[0]?.ok
      && (await run(r.snapFresh, [params[0], params[1], params[2]])).length) {
      variant = 'snapshot';
      return (await q(r.snap, params))[0];
    }
    if (!reason) {
      variant = 'rollup';
      // CVL-388 QA-101: the events tail is bounded by the watermark just read, as a constant. Through `(select w from st)`
      // [removed when published: a note that named a real site or a private business detail]
      // as a literal the received_at index range applies (QA-094's TAIL_BOUND, for every rolled read).
      let sql = r.roll.split(TAIL_W).join(tailBoundLiteral(s.w));
      // CVL-863 D3: the heatmap points tail too (/heatmap-pages). As an InitPlan its bound was only a filter, so the
      // [removed when published: a note that named a real site or a private business detail]
      sql = sql.split(TAIL_HW).join(tailBoundLiteral(s.hw));
      // CVL-838: a window of 7 days or more reads day rows where they are built and clean (rollup-day.mjs), when
      // CVL_ROLLUP_DAY_READS is on and 0572 is applied; the same answer, about one row per key and day.
      // 21 Nov: not while the site has a marked built day (DAY_MARKED_SQL): then the hours, as flag off, reason 'marked'.
      // `evenMarked` (the weekly reader parity, which checks DAY_ROWS itself, its marked days' branch too) skips the probe.
      // ponytail: a mark committed between this probe and the read only makes DAY_ROWS' last branch read that one day's
      // hours (slower, still exact); no lock.
      if (rollupDayOn() && DAY_READS.has(name) && dayWindow(...params.filter((p) => typeof p === 'string' && DATE_PARAM.test(p)))
        && (await run(DAY_TABLE_SQL))[0]?.ok) {
        // Through q, as DAY_ROWS: the read's own zone, not workspaces.report_timezone again (BL #2652 NIT-1).
        if (!evenMarked && (await q(DAY_MARKED_SQL, [params[0]]))[0]?.marked) reason = 'marked';
        else {
          sql = withDayRows(sql);
          variant = 'rollup-day';
        }
      }
      // [removed when published: a note that named a real site or a private business detail]
      // `path`) at one row (workspace and grain read as independent; statistics fresh), so it joins them to exits and
      // [removed when published: a note that named a real site or a private business detail]
      // These reads plan their rollup statement without nested loops (the lateral address join still runs as one: it
      // is the only plan for it), inside this READ ONLY transaction only, and put the default back at once, so the raw
      // read an estimate falls back to below keeps its own plan.
      if (r.nestloop === false) await run('set local enable_nestloop = off');
      const [row] = await q(sql, [...params, ...r.marks(s)]);
      if (r.nestloop === false) await run('set local enable_nestloop to default');
      const blob = row.blob ?? row;
      if (blob.estimated == null) {
        delete blob.estimated;
        return row;
      }
      // [removed when published: a note that named a real site or a private business detail]
      if (r.estimatesOnBigSite && s.big) return row;
      reason = 'estimated';
    }
    // CVL-582 S17c (review #1836 r2): raw here (a zone the hourly rows do not divide, past ROLLUP_KEEP_DAYS, not ready):
    // over an archived month the read refuses (ArchivedWindow, server.mjs answers { refused: 'archived' }) instead of
    // counting it as zero. /live has no dates and is always recent; heatmap-pages reads heatmap_points, which is never
    // archived (review #1836 r3).
    if (name !== 'live' && name !== 'heatmap-pages') {
      const [from = null, to = null] = params.filter((p) => typeof p === 'string' && DATE_PARAM.test(p));
      await refuseArchived(run, params[0], from, to);
      // /summary also reads the period before its window (always: Home sends no compare flag). Checked apart, so a live
      // range whose comparison alone reaches the month says ARCHIVE.comparison, never "This range reaches" (review #2052).
      if (name === 'summary' && from && to) {
        await refuseArchived(run, params[0], addDays(from, -span(from, to)), addDays(from, -1)).catch(asComparisonRefusal);
      }
    }
    variant = 'raw';
    return (await q(r.raw, params))[0];
  }).then((row) => {
    if (info) Object.assign(info, readContext(params, s, variant, reason));
    return row;
  }).catch((err) => {
    // The report names the site, the days, which statement failed and why it ran, and the rollup flags.
    if (err && typeof err === 'object') err.readContext = readContext(params, s, variant, reason);
    throw err;
  });
}

/** snapshot() over a pg.Pool: one client, one REPEATABLE READ READ ONLY transaction. */
export const poolSnapshot = (pool) => async (fn) => {
  const client = await pool.connect();
  let broken;
  try {
    await client.query('begin isolation level repeatable read read only');
    const out = await fn(async (sql, params) => (await client.query(sql, params)).rows);
    await client.query('commit');
    return out;
  } catch (err) {
    // A failed transaction may leave the connection mid-transaction (a client-side
    // query_timeout does not end it): destroy it, never hand it back to the pool.
    // Incident 2026-10-16: a leftover READ ONLY transaction refused ingest INSERTs.
    broken = err;
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release(broken);
  }
};

/** snapshot() over a PgDriver (packages/db/src/driver.ts): its transaction, made REPEATABLE READ READ ONLY. */
export const driverSnapshot = (db) => (fn) => db.transaction(async (tx) => {
  await tx.exec('set transaction isolation level repeatable read, read only');
  return fn((sql, params) => tx.query(sql, params));
});
