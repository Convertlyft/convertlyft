// CVL-388 S6-1: the KPI header's figures (cvl_kpi, GET /api/reports/kpi) without reading every event of the window.
// $1 workspace · $2/$3 the report days (the door counts UTC days: run through zoned(sql, 'UTC')) · $4 the purchase stage.
//
// Visits are the sessions that STARTED in the window (= Home and Traffic, the S10 rule), read from `sessions`:
// visitors, visits, not-a-visit sessions, converted and crashed visits, the engaged-time median, and (S10, cvl_kpi
// home) visits from Google search (= Home's From Google, summary-sql.mjs) and by device (channel-sql.mjs deviceClass).
// Purchase events and the LCP p75 are event figures: the rollups up to the watermark plus the events received after it (KPI_ROLLUP_SQL),
// or every event of the window while the rollup is not ready (KPI_RAW_SQL). The two agree (kpi-sql.test.ts).
import { ROLLUP_KEEP_DAYS, ROLLUP_TZ, dayHour, dayStart, engagedBucket, hasDroppedMonth, hourAligned, hoursOf, percentileCtes, readDay, readDayStart,
  refuseArchived, sketchCountAgg, sketchHash, sketchRows, stateCte, sthruHour, vitalBucket } from './rollup-core-sql.mjs';
import { tailVitals, windowValueSeek } from './rollup-analytics-sql.mjs';
// CVL-582 S17c: the archived-window check, for the TS readers (this module has declarations; rollup-core-sql.mjs has none).
export { ArchivedWindow, archivedComparisonLine, archivedLine, archivedSince, archivedSinceLine, asComparisonRefusal, refuseArchived } from './rollup-core-sql.mjs';
import { ROLLUP_SESSIONS_V_389, ROLLUP_SESSIONS_V_COUNTRY, eventsVersionOk } from './rollup-write-sql.mjs';
import { zoned } from './report-tz-sql.mjs';
import { VISIT } from './summary-sql.mjs';
import { NOT_CARRIED, NOT_SIGN_IN, STORED_CHANNEL, deviceClass } from './channel-sql.mjs';

// The per-visit columns SESSION_FIELDS reads beyond the stored ones (from Google, device class); reports.kpiTotals selects them too.
export const SESSION_DERIVED = `entry_channel_detail = 'organic_search' and entry_platform = 'google'${NOT_SIGN_IN}${NOT_CARRIED} ggl, ${deviceClass('entry_device')} dv`;

const B_CTE = `b as (select ${readDayStart('$2::date')} f_at, ${readDayStart('$3::date + 1')} end_at)`;
const SESSION_CTES = `${B_CTE},
s as materialized (select visitor_id, is_visit, likely_bot, converted, crashed, engaged_ms,
    ${SESSION_DERIVED} from sessions
  where workspace_id = $1 and not is_internal and started_at >= (select f_at from b) and started_at < (select end_at from b))`;

// QA-040: a visit is Home's visit (summary-sql.mjs VISIT): likely bots are left out, as on every room.
// QA-072: reports.kpiTotals reads these too (filtered and part-day windows), over its own `s`.
export const SESSION_FIELDS = `(select count(distinct visitor_id) filter (where ${VISIT}) from s)::int visitors,
  (select count(*) filter (where ${VISIT}) from s)::int sessions,
  (select count(*) filter (where not is_visit) from s)::int not_a_visit_sessions,
  (select count(*) filter (where is_visit and likely_bot) from s)::int likely_bot_visits,
  (select count(*) filter (where ${VISIT} and converted) from s)::int converted_sessions,
  (select count(*) filter (where ${VISIT} and crashed) from s)::int errored_sessions,
  (select percentile_cont(0.5) within group (order by engaged_ms) from s where ${VISIT} and engaged_ms > 0) engaged_ms_median,
  (select count(*) filter (where ${VISIT} and ggl) from s)::int from_google,
  (select count(*) filter (where ${VISIT} and dv = 'phone') from s)::int phones,
  (select count(*) filter (where ${VISIT} and dv = 'desktop') from s)::int computers,
  (select count(*) filter (where ${VISIT} and dv = 'unrecorded') from s)::int unknown_devices`;

/** Every event of the window: for a site whose rollup is not ready (small, or still building). */
export const KPI_RAW_SQL = `with ${SESSION_CTES},
ev as (select event_key, stage_id, properties from events_v2 where workspace_id = $1 and not is_internal
    and occurred_at >= (select f_at from b) and occurred_at < (select end_at from b)
    and (stage_id = $4::uuid or event_key = 'web_vitals')),
-- CVL-770: a speed reading by its key, as the rollup's tail reads it ("stage_id is distinct from $4" dropped every one
-- when a site has no purchase stage, $4 null).
lcp as (select (properties->>'lcp')::numeric::float8 v from ev where event_key = 'web_vitals' and properties ? 'lcp')
select ${SESSION_FIELDS},
  (select count(*) from ev where stage_id = $4::uuid)::int purchase_events,
  (select percentile_cont(0.75) within group (order by v) from lcp) lcp_p75_ms,
  (select count(*) from lcp)::int lcp_samples`;

/**
 * The rollups (grains 'stage' and 'vital_bucket'/'vital_value', rollup-write-sql.mjs) up to events_wm, and the events
 * received after it: the same pattern, buckets and percentile as /analytics' vitals (rollup-analytics-sql.mjs).
 */
const EVENT_ROLLUP_CTES = `days as (select generate_series($2::date, $3::date, interval '1 day')::date d),
tail as materialized (select event_key, stage_id, properties, ${readDay('occurred_at')} d from events_v2
  where workspace_id = $1 and not is_internal and received_at > (select w from st)
    and occurred_at >= (select f_at from b) and occurred_at < (select end_at from b)
    and (stage_id = $4::uuid or event_key = 'web_vitals')),
vb as (select 'lcp'::text g, k2::numeric b, n from rollup_hour
    where workspace_id = $1 and grain = 'vital_bucket' and k1 = 'lcp' and ${hoursOf('$2::date', '$3::date')}
  union all select 'lcp', ${vitalBucket("'lcp'", "(properties->>'lcp')::numeric")}, 1 from tail
    where event_key = 'web_vitals' and properties ? 'lcp'),
${percentileCtes('pl', { buckets: 'select g, b, n from vb', p: 0.75,
    valuesFor: (t) => `${windowValueSeek('vital_value', `${t}.g`, `${t}.b`)} union all ${tailVitals(`${t}.g`, `${t}.b`)}` })}`;
const EVENT_ROLLUP_FIELDS = `((select coalesce(sum(n), 0) from rollup_hour where workspace_id = $1 and grain = 'stage' and k1 = $4::text
      and ${hoursOf('$2::date', '$3::date')})
    + (select count(*) from tail where stage_id = $4::uuid))::int purchase_events,
  (select p from pl_res where g = 'lcp') lcp_p75_ms,
  (select coalesce(sum(n), 0) from vb)::int lcp_samples`;
export const KPI_ROLLUP_SQL = `with ${stateCte('table')}, ${SESSION_CTES},
${EVENT_ROLLUP_CTES}
select ${SESSION_FIELDS},
  ${EVENT_ROLLUP_FIELDS}`;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * session of the window into `s`, then a distinct count and a sort for the median, in one statement past Vercel's 10 s).
 * Home's session side instead (rollup-summary-sql.mjs): the 'channel' rows of rollup_session_hour for the hours up to
 * the end of sessions_through, and `sessions` only after it (`so`, the raw tail). Visitors come from the rows' bottom-k
 * sketches, an estimate once any row was cut (`visitors_estimated`, Home's "estimated"); the engaged-time median from
 * the 'engaged_bucket' / 'engaged_value' grains, which keep every value, so it is exact (percentileCtes, D4).
 * Only for a site whose stored session rule leaves likely bots out (the V388/V389 rule, SESSION_RULES): the plain rule's
 * rows count them, so such a site reads `sessions` as before. Visits from Google are read raw, as Home reads them, on
 * their partial index (0593). The two counts of what is left out, not-a-visit sessions and likely-bot visits, have no
 * stored source; they are KPI_LEFT_OUT_SQL, a statement of their own after this one.
 */
// The hours the session grains are read for: the window's, up to the end of sessions_through. Every grain the
// day-replace writes (the channel rows AND the engaged buckets and values) stops there, and the raw tail (so) reads
// the rest, so an hour past it is never counted twice.
const rolledHours = (h = 'hour') => `${h} >= ${dayHour('$2::date')} and ${h} < least(${dayHour('$3::date + 1')}, ${sthruHour('(select sthru from st)')})`;
const SESSION_ROWS_CTES = `${B_CTE},
rs as materialized (select sessions, conversions, crashed, engaged_sum, engaged_cnt, entry_channel ch, ${deviceClass('device')} dv, ids, ids_cut
  from rollup_session_hour where workspace_id = $1 and grain = 'channel' and ${rolledHours()}),
so as materialized (select visitor_id, converted, crashed, engaged_ms, ${STORED_CHANNEL} ch, ${deviceClass('entry_device')} dv
  from sessions where workspace_id = $1 and not is_internal and ${VISIT}
    and started_at >= greatest((select f_at from b), ${dayStart('(select sthru from st) + 1')}) and started_at < (select end_at from b))`;
const SX_CTE = `sx as (select ch, dv, sum(n) n, sum(conv) conv, sum(cr) cr, sum(esum) esum, sum(ecnt) ecnt from (
    select ch, dv, sessions n, conversions conv, crashed cr, engaged_sum esum, engaged_cnt ecnt from rs
    union all select ch, dv, 1, converted::int, crashed::int, engaged_ms, 1 from so) z group by ch, dv)`;
const ENGAGED_CTES = `eb as (select 'all'::text g, k2::numeric b, n from rollup_hour
    where workspace_id = $1 and grain = 'engaged_bucket' and k1 = 'engaged' and ${rolledHours()}
  union all select 'all', ${engagedBucket('engaged_ms')}, 1 from so where engaged_ms > 0),
${percentileCtes('pe', { buckets: 'select g, b, n from eb', p: 0.5,
    valuesFor: (t) => `select r2.k3::numeric::float8 v, r2.n from rollup_hour r2
      where r2.workspace_id = $1 and r2.grain = 'engaged_value' and r2.k1 = 'engaged' and r2.k2 = (${t}.b)::text and ${rolledHours('r2.hour')}
      union all select engaged_ms::float8, 1 from so where engaged_ms > 0 and ${engagedBucket('engaged_ms')} = ${t}.b` })}`;
const SESSION_ROLLUP_CTES = `${SESSION_ROWS_CTES},
${SX_CTE},
${ENGAGED_CTES}`;
const sxSum = (col, where = 'true') => `(select coalesce(sum(${col}), 0) from sx where ${where})::int`;
const MEDIAN = `(select p from pe_res where g = 'all')`;

export const KPI_ROLLUP_SESSIONS_SQL = `with ${stateCte('table')}, ${SESSION_ROWS_CTES},
${SX_CTE}
select ${sxSum('n')} sessions, ${sxSum('conv')} converted_sessions, ${sxSum('cr')} errored_sessions,
  ${sxSum('n', "dv = 'phone'")} phones, ${sxSum('n', "dv = 'desktop'")} computers, ${sxSum('n', "dv = 'unrecorded'")} unknown_devices`;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * these three too): each part that grows with the window and is not one of the rollup rows' sums is a statement of
 * its own, boxed (PART_TIMEOUT_MS), so one that runs out of time costs that part only (`unread`), never the answer.
 * Visitors: the rows' bottom-k sketches and the raw tail's visitors, a distinct count over every visitor id held.
 */
export const KPI_VISITORS_SQL = `with ${stateCte('table')}, ${SESSION_ROWS_CTES},
tv as (select ${sketchCountAgg('h', 'c')} vis, coalesce(bool_or(c), false) cut from (
    select h, rs.ids_cut c from ${sketchRows('rs')} union all select ${sketchHash('visitor_id')}, false from so) z)
select (select vis from tv)::int visitors, (select cut from tv) visitors_estimated`;
/** Visits from Google: no rollup grain holds the entry platform, so raw, on their partial index (0593), as Home reads them. */
export const KPI_FROM_GOOGLE_SQL = `with ${B_CTE}
select (select count(*) from sessions where workspace_id = $1 and not is_internal and ${VISIT}
      and started_at >= (select f_at from b) and started_at < (select end_at from b)
      and entry_channel_detail = 'organic_search' and entry_platform = 'google'${NOT_SIGN_IN}${NOT_CARRIED})::int from_google`;
/**
 * [removed when published: a note that named a real site or a private business detail]
 * the engaged median, its buckets and values over the rolled hours and the raw tail's engaged times.
 */
export const KPI_ENGAGED_SQL = `with ${stateCte('table')}, ${SESSION_ROWS_CTES},
${ENGAGED_CTES}
select ${MEDIAN} engaged_ms_median`;
/** The event figures: the rollups up to the events watermark and the events received after it (the tail). */
export const KPI_EVENTS_SQL = `with ${stateCte('table')}, ${B_CTE},
${EVENT_ROLLUP_CTES}
select ${EVENT_ROLLUP_FIELDS}`;
/** 4 s each, as the left-out counts: under half of Vercel's 10 s for one statement. */
export const PART_TIMEOUT_MS = 4_000;
/** What a part out of time says, on both doors (the composer's figure reason, the in-process tool's note). */
export const NOT_READ_IN_TIME = Object.freeze({
  visitors: 'Visitors could not be counted in time for this range on a site this busy; the visits and other figures here are complete. Ask for fewer days.',
  from_google: 'Visits from Google could not be counted in time for this range on a site this busy; every other figure here is complete. Ask for fewer days.',
  events: 'Page speed and purchase events could not be read in time for this range on a site this busy; the visit figures here are complete. Ask for fewer days.',
  engaged: 'The engaged time could not be read in time for this range on a site this busy; the visits and other figures here are complete. Ask for fewer days.',
});
/** Each boxed part: its statement, the parameters it takes, and what it answers when it runs out of time. */
const PARTS = [
  ['visitors', KPI_VISITORS_SQL, 3, { visitors: null, visitors_estimated: false }],
  ['from_google', KPI_FROM_GOOGLE_SQL, 3, { from_google: null }],
  ['events', KPI_EVENTS_SQL, 4, { purchase_events: null, lcp_p75_ms: null, lcp_samples: null }],
  ['engaged', KPI_ENGAGED_SQL, 3, { engaged_ms_median: null }],
];

/**
 * cvl_sessions_summary's figures over the same rows: visits, converted, crashed, the mean and median engaged time, and
 * the visits by stored channel (sessionSummary's SESSION_CHANNEL = STORED_CHANNEL, the channel the writer stores).
 */
export const SESSIONS_ROLLUP_SQL = `with ${stateCte('table')}, ${SESSION_ROLLUP_CTES}
select ${sxSum('n')} sessions, ${sxSum('conv')} converted, ${sxSum('cr')} crashed,
  (select round(sum(esum)::numeric / nullif(sum(ecnt), 0))::int from sx) avg_engaged_ms, round(${MEDIAN})::int engaged_ms_median,
  (select coalesce(json_agg(json_build_object('channel', channel, 'sessions', n, 'converted', conv) order by n desc, channel), '[]'::json)
    from (select coalesce(ch, 'unknown') channel, sum(n)::int n, sum(conv)::int conv from sx group by 1) c) by_channel`;

/**
 * What the visit figures leave out, in the window: not-a-visit sessions and likely-bot visits. One range of
 * [removed when published: a note that named a real site or a private business detail]
 * Read in a statement of its own, after the figures, under LEFT_OUT_TIMEOUT_MS when the caller can box it, so it can
 * never cost the answer: on a timeout both are null and the answer says why (LEFT_OUT_UNCOUNTED).
 */
export const KPI_LEFT_OUT_SQL = `select count(*) filter (where not is_visit)::int not_a_visit_sessions,
    count(*) filter (where is_visit and likely_bot)::int likely_bot_visits
  from sessions where workspace_id = $1 and not is_internal
    and started_at >= ${readDayStart('$2::date')} and started_at < ${readDayStart('$3::date + 1')}`;
/** 4 s: ten times the measured 30-day read above, and under half of Vercel's 10 s for one statement. */
export const LEFT_OUT_TIMEOUT_MS = 4_000;
export const LEFT_OUT_UNCOUNTED = 'Not counted on a window this large; ask for fewer days.';
/** The stored session rules that leave likely bots out (rollup-write-sql.mjs byCountry): their rows are Home's visits. */
const SESSION_RULES = [ROLLUP_SESSIONS_V_COUNTRY, ROLLUP_SESSIONS_V_389];


/** The site's rollup state, read before choosing the statement. */
export const KPI_STATE_SQL = 'select status, tz, events_v, sessions_v, held_since is not null held from rollup_state where workspace_id = $1';

const DAY_MS = 86_400_000;
/** How far back a rollup read reaches (rollup-read.mjs ROLLUP_READ_MAX_DAYS). */
const MAX_DAYS = 366;

/**
 * The UTC days [from, to] a window covers, or null when it is not whole days. No start = the last MAX_DAYS days.
 * ponytail: "all time" is capped at a year; no site has older data yet (the first events are from 2026-08).
 */
export function kpiDays(from, to, now = new Date()) {
  if (!to || !/T23:59:59(\.\d{1,3})?Z$/.test(to)) return null;
  if (from && !/T00:00:00(\.0{1,3})?Z$/.test(from)) return null;
  const toDay = to.slice(0, 10);
  const floor = new Date(now.getTime() - (MAX_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
  const fromDay = from ? from.slice(0, 10) : floor;
  return fromDay > toDay ? null : [fromDay, toDay];
}

const round = (v) => (v === null || v === undefined ? null : Math.round(Number(v)));

/**
 * The KPI totals for an unfiltered window of whole UTC days, or null for any other window (a source or campaign
 * filter, internal traffic included, a part day): those keep reports.kpiTotals. `q(sql, params) → rows`. The rollup
 * statement when the site's rollup is ready and built by either event rule (S5: the plain one or the V388 one, which
 * differ only in dead swipes, never read here); every event otherwise.
 */
export async function readKpiTotals(q, workspaceId, purchaseStageId, opts, now = new Date(), box) {
  if (opts.includeInternal || opts.source || opts.campaign) return null;
  const days = kpiDays(opts.from, opts.to, now);
  if (!days) return null;
  return readDaysIn(q, workspaceId, purchaseStageId, days[0], days[1], 'UTC', now, box);
}

/**
 * CVL-1035: `box(ms, run)` runs `run(q)` as its own statement under a statement timeout of `ms`. boxOn(driver) is
 * that, in a transaction of its own; a caller already inside one passes none, and the left-out counts then read on
 * `q` as the figures do (a timeout is the caller's refusal, as before).
 */
export const boxOn = (driver) => (ms, run) => driver.transaction(async (tx) => {
  await tx.exec(`set local statement_timeout = '${ms}ms'`);
  return run((sql, p) => tx.query(sql, p));
});
// = .archive/web/lib/mcp/window-timeout.ts: Postgres's statement timeout, or Vercel's 10 s query_timeout.
export const isTimeout = (err) => err?.code === '57014' || /Query read timeout|statement timeout/.test(String(err?.message ?? ''));

async function leftOut(q, box, zone, params) {
  const sql = zoned(KPI_LEFT_OUT_SQL, zone);
  if (!box) return (await q(sql, params))[0];
  try {
    return (await box(LEFT_OUT_TIMEOUT_MS, (bq) => bq(sql, params)))[0];
  } catch (err) {
    if (!isTimeout(err)) throw err;
    return { not_a_visit_sessions: null, likely_bot_visits: null };
  }
}

/**
 * The boxed parts (PARTS), one statement each, in order: a box that runs out of time answers that part's nulls and
 * names it in `unread`; any other failure is not hidden. With no box (a caller already inside a transaction) each runs
 * on `q`, and its timeout is the caller's, as leftOut's.
 */
async function parts(q, box, zone, params) {
  const out = { unread: [] };
  for (const [name, sql, n, nulls] of PARTS) {
    const z = zoned(sql, zone);
    const p = params.slice(0, n);
    try {
      Object.assign(out, (box ? await box(PART_TIMEOUT_MS, (bq) => bq(z, p)) : await q(z, p))[0]);
    } catch (err) {
      if (!box || !isTimeout(err)) throw err;
      Object.assign(out, nulls);
      out.unread.push(name);
    }
  }
  return out;
}

/** The site's rollup state, and whether a read of [fromDay, toDay] in `zone` may use it (else every event, raw). */
async function rollupGate(q, workspaceId, fromDay, toDay, zone, now) {
  const [s] = await q(KPI_STATE_SQL, [workspaceId]);
  const floor = new Date(now.getTime() - (MAX_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
  // CVL-485: a site held for a moved rule is read on its stored version until its night rebuild.
  const built = s?.status === 'ready' && s.tz === ROLLUP_TZ && (eventsVersionOk(s.events_v) || s.held === true) && hourAligned(zone);
  // CVL-582 S17c (owner B2): past MAX_DAYS a window reads raw, but a site with a dropped month has nothing raw for it;
  // inside ROLLUP_KEEP_DAYS its rollups are the only copy.
  const keepFloor = new Date(now.getTime() - (ROLLUP_KEEP_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
  const ready = built && (fromDay >= floor || (fromDay >= keepFloor && (await hasDroppedMonth(q, workspaceId))));
  // Review #1836: read raw over a dropped month, the month would count as zero: refused, naming it (ArchivedWindow).
  if (!ready) await refuseArchived(q, workspaceId, fromDay, toDay, now);
  return { ready, sessions: ready && SESSION_RULES.includes(s.sessions_v) };
}

/**
 * Report days [fromDay, toDay] in `zone`: the rollup statement when the site's rollup is ready and built by the rules
 * read here, and the zone's hours divide into its days (K4, hourAligned); every event otherwise. CVL-770 (Orch, after
 * [removed when published: a note that named a real site or a private business detail]
 * Home's read of it costs.
 */
async function readDaysIn(q, workspaceId, purchaseStageId, fromDay, toDay, zone, now, box) {
  const gate = await rollupGate(q, workspaceId, fromDay, toDay, zone, now);
  const params = [workspaceId, fromDay, toDay, purchaseStageId];
  if (gate.sessions) {
    const [row] = await q(zoned(KPI_ROLLUP_SESSIONS_SQL, zone), params.slice(0, 3));
    const read = await parts(q, box, zone, params);
    return { ...shaped({ ...row, ...read }, true), ...(await leftOut(q, box, zone, params.slice(0, 3))), sessions_rollup: true };
  }
  const [row] = await q(zoned(gate.ready ? KPI_ROLLUP_SQL : KPI_RAW_SQL, zone), params);
  return { ...shaped(row, gate.ready), visitors_estimated: false, sessions_rollup: false, unread: [] };
}

const shaped = (row, rollup) => ({ ...row, engaged_ms_median: round(row.engaged_ms_median), lcp_p75_ms: round(row.lcp_p75_ms), rollup });

/**
 * CVL-1035: cvl_sessions_summary's figures for report days [fromDay, toDay] in `zone` from the rollups (SESSIONS_ROLLUP_SQL)
 * plus the not-a-visit count (KPI_LEFT_OUT_SQL, boxed as above), or null when the site cannot be read so (not ready,
 * or the plain session rule): the caller then reads sessionSummary, every session, as before.
 */
export async function readSessionsDays(q, workspaceId, fromDay, toDay, zone, now = new Date(), box) {
  const gate = await rollupGate(q, workspaceId, fromDay, toDay, zone, now);
  if (!gate.sessions) return null;
  const [row] = await q(zoned(SESSIONS_ROLLUP_SQL, zone), [workspaceId, fromDay, toDay]);
  const left = await leftOut(q, box, zone, [workspaceId, fromDay, toDay]);
  return { ...row, not_a_visit_sessions: left.not_a_visit_sessions };
}

/**
 * The same figures for whole report days [fromDay, toDay] in `zone`: the in-process cvl_kpi (Ask's catalogue,
 * apps/mcp-server/lib/tools/data.ts) and the door's cvl_kpi over a site's own days (composers/kpi.ts, #2199), so they
 * count Home's visit, never reports.kpiTotals' older one. The rollups when ready (any zone whose hours divide into its
 * days, K4), every event of the window in that zone otherwise; over a dropped month it refuses (review #1836).
 */
export async function readKpiDays(q, workspaceId, purchaseStageId, fromDay, toDay, zone, now = new Date(), box) {
  return readDaysIn(q, workspaceId, purchaseStageId, fromDay, toDay, zone, now, box);
}
