// Daily rollups: the parity check's pieces (ROLLUPS-DESIGN.md §4), shared by
// scripts/rollup-parity.mjs (production, read-only) and tests/rollup-parity.test.ts
// (pglite), so the test runs exactly the statements the gate runs.
//
// ONE STATEMENT PER COMPARISON. The raw read and its rollup twin are two scalar
// subqueries of one SELECT, so both see one snapshot, and the rollup reads its
// watermarks from rollup_state inside that same statement ('table' form).
import { ANALYTICS_SQL, LIVE_SQL } from './live-sql.mjs';
import { HEATMAP_META_SQL, PATHS_SQL } from './explore-sql.mjs';
import { summaryWindow, SUMMARY_SQL } from './summary-sql.mjs';
import { liveEventsRollupSql, summaryRollupSql } from './rollup-summary-sql.mjs';
import { analyticsRollupSql } from './rollup-analytics-sql.mjs';
import { heatmapMetaRollupSql, pathsRollupSql } from './rollup-paths-sql.mjs';
import { HOUR_BUCKET, hoursOf, readDayStart, sthruHour } from './rollup-core-sql.mjs';
import { SOURCES_PARITY_RAW_SQL, SOURCES_PARITY_ROLLUP_SQL } from './sources-sql.mjs';
import { PAGE_DETAIL_SQL, PAGES_SQL, pageDetailRollupSql, pagesRollupSql } from './pages-sql.mjs';
import { SESSIONS_DID_SQL, sessionsDidRollupSql } from './sessions-sql.mjs';
import { HOURLY } from './rollup-write-sql.mjs';

/**
 * CVL-388 S6: visits per country over report days [$2, $3] — raw `sessions`, and its twin: the session rollup's
 * total grain ('crashed') up to the writer's sessions_through, the raw visits after it. Compared only for a site
 * whose session rows carry the country split (ROLLUP_SESSIONS_V_COUNTRY); before that every rollup row says unknown.
 */
const VISITS = `workspace_id = $1 and not is_internal and is_visit and not likely_bot`;
const toCountries = (rows) => `select coalesce(json_object_agg(k, n order by k), '{}'::json) from (${rows}) x`;
export const SESSION_COUNTRIES_SQL = toCountries(`select coalesce(country, 'unknown') k, count(*)::int n from sessions
  where ${VISITS} and started_at >= ${readDayStart('$2::date')} and started_at < ${readDayStart('$3::date + 1')} group by 1`);
const STHRU = `coalesce((select sessions_through from rollup_state where workspace_id = $1), '-infinity'::date)`;
export const SESSION_COUNTRIES_ROLLUP_SQL = toCountries(`select k, sum(n)::int n from (
    select coalesce(country, 'unknown') k, sum(sessions) n from rollup_session_hour
     where workspace_id = $1 and grain = 'crashed' and ${hoursOf('$2::date', '$3::date')} and hour < ${sthruHour(STHRU)} group by 1
    union all
    select coalesce(country, 'unknown'), count(*) from sessions
     where ${VISITS} and started_at >= greatest(${readDayStart('$2::date')}, ${sthruHour(STHRU)} at time zone 'UTC')
       and started_at < ${readDayStart('$3::date + 1')} group by 1) r group by k`);

import { ERRORS_PAGE, ERRORS_ROOM_SQL, ERRORS_ROWS_SQL, errorsRoomRollupSql, errorsRowsRollupSql } from './errors-sql.mjs';

const live = (sql) => `select json_build_object('events', l.events) from (${sql}) l`;

/**
 * CVL-914 (owner 15 Nov, "fix the check only"): replay-sweep deletes heatmap points received over 90 days ago (F10,
 * HEATMAP_RETENTION_DAYS) and the rollup keeps their counts, as F10 meant: the picker's nAll stays all-time. The raw
 * read counts only the points still held, so the gate compares /heatmap-pages over what both sides hold: points from
 * the UTC midnight HEATMAP_HELD_DAYS before the window's clock (`now`; a window without one is compared whole). An
 * hour boundary, so a rollup hour is in or out whole; two days inside the sweep's cutoff, so a swept point would have
 * to be dated that far past its receipt.
 * ponytail: a pre-clamp row (CVL-895) dated more than about 1.9 days past its receipt still differs once swept. nAll is
 * heatmap_all less the hours before the floor, which holds while the writer keeps hour rows (ROLLUP_KEEP_DAYS, 731
 * days: from Aug 2028 for the oldest sites); past that, count nAll from the held hours instead.
 */
export const HEATMAP_HELD_DAYS = 88;
/** The floor's date (UTC) for a window's clock, or null (no clock: compared whole). */
export const heatmapHeldFrom = (now) => (now == null ? null : new Date(now - HEATMAP_HELD_DAYS * 86_400_000).toISOString().slice(0, 10));
const HELD = '($4::date)::timestamp'; // a UTC wall clock, as rollup_hour.hour
const HELD_POINT = `($4::date is null or occurred_at >= ${HELD} at time zone 'UTC')`;
const swap = (sql, [from, to]) => {
  if (sql.split(from).length !== 2) throw new Error(`the /heatmap-pages read moved; not found once: ${from}`);
  return sql.replace(from, () => to);
};
export const HEATMAP_META_HELD_SQL = swap(HEATMAP_META_SQL,
  ['from heatmap_points where workspace_id = $1 group by 1, 2', `from heatmap_points where workspace_id = $1 and ${HELD_POINT} group by 1, 2`]);
export const HEATMAP_META_HELD_ROLLUP_SQL = [
  ['and received_at > (select hw from st)', `and received_at > (select hw from st) and ${HELD_POINT}`],
  ['and $2::date is not null and', `and ($4::date is null or hour >= ${HELD}) and $2::date is not null and`],
  ["grain = 'heatmap_all'", `grain = 'heatmap_all'
    union all select k1, k2, case when $2::date is null then -n else 0 end, -n from rollup_hour
      where workspace_id = $1 and grain = 'heatmap' and hour < ${HELD}`],
  // CVA-6: a pair whose every point is before the floor nets to nAll 0 here and has no row on the raw side; drop it.
  ['group by 1, 2),\n  busiest as', 'group by 1, 2 having sum(n_all) <> 0),\n  busiest as'],
].reduce(swap, heatmapMetaRollupSql('table'));

/**
 * CVL-947 (Bugs Lead, #2605): the reads compare only what they return, so a stored cell no read uses was never
 * checked: a count summary and analytics read through its sketch (country, stage, own_crash), one only Home reads
 * (stage, vital_value), a cell outside a read's top rows. Here every event-grain hour cell of the report days, as
 * stored, against the same cells re-derived from raw by the writer's own slice statement (its `add` rows, nothing
 * inserted) over everything received from the first day's start to the site's watermark. Ingest keeps occurred_at
 * within 5 minutes after receipt (OCCURRED_AT_MAX_AHEAD_MS), as LATE_EVENTS reads it. The counts n and m only:
 * the sketches are what the reads above compare. Each side is one jsonb, grain → '<hour> <k1>' → k2 → k3 → n, or
 * [n, m] when m is not 0: a difference is named by its grain, and a load whose source moved after the fold
 * (slow_split's `channels` split) reads as a channels object whose totals agree, which sourceMovedOnly names.
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * (md_*) never run: about 8.5 s there. Moves stay compared only through /paths' returned rows, as before CVL-947, so
 * a wrong move cell outside its top rows stays blind (follow-up: a semi-join in place of the ANY, with its own timing).
 */
const SLICE_ADD = HOURLY.EVENT_SLICE_SQL.split('\ninsert into')[0]
  .replaceAll('$2::timestamptz', `(${readDayStart('$2::date')} - interval '5 minutes')`)
  .replaceAll('$3::timestamptz', '(select events_wm from rollup_state where workspace_id = $1)');
// BL #2611: after the swap the slice may name only $1 and the window's first day; any other $2 or a $3 would bind the
// date parameters silently.
if (!HOURLY.EVENT_SLICE_SQL.includes('\ninsert into') || /\$3\b|\$2(?!::date)|\$[4-9]/.test(SLICE_ADD)) {
  throw new Error("the writer's slice statement moved: its rows or its bounds were not found as GRAINS_RAW_SQL reads them");
}
/** The grains the slice statement writes (and only it): each `select '<grain>'` of its `add` rows. */
export const SLICE_GRAINS = [...SLICE_ADD.matchAll(/select '([a-z0-9_]+)'/g)].map((m) => m[1]);
/** The grains 'grains' compares: every slice grain but move (above). */
export const GRAINS_COMPARED = SLICE_GRAINS.filter((g) => g !== 'move');
const cellsJson = (rows) => `select coalesce(jsonb_object_agg(grain, h), '{}'::jsonb) from (
    select grain, jsonb_object_agg(hk, x) h from (select grain, hk, jsonb_object_agg(k2, x) x from (
      select grain, hour::text || ' ' || coalesce(k1, '(null)') hk, coalesce(k2, '(null)') k2,
        jsonb_object_agg(coalesce(k3, '(null)'), case when m = 0 then to_jsonb(n) else jsonb_build_array(n, m) end) x
      from (${rows}) c where n <> 0 or m <> 0 group by 1, 2, 3) a group by 1, 2) b group by 1) z`;
export const GRAINS_RAW_SQL = `${SLICE_ADD}
${cellsJson(`select grain, d as hour, k1, k2, k3, n, m from add where grain <> 'move' and ${hoursOf('$2::date', '$3::date', 'd')}`)}`;
export const GRAINS_ROLLUP_SQL = cellsJson(`select grain, hour, k1, k2, k3, n, m from rollup_hour where workspace_id = $1
    and grain = any('{${GRAINS_COMPARED.join(',')}}'::text[]) and ${hoursOf('$2::date', '$3::date')}`);

/** Per endpoint: the raw read, its rollup twin, and the parameters of a window. */
export const PARITY_ENDPOINTS = {
  summary: { raw: SUMMARY_SQL, roll: summaryRollupSql('table'),
    params: (ws, w) => [ws, null, true, ...summaryWindow(w.from, w.to, w.now)] },
  analytics: { raw: ANALYTICS_SQL, roll: analyticsRollupSql('table'), params: (ws, w) => [ws, w.from, w.to] },
  paths: { raw: PATHS_SQL, roll: pathsRollupSql('table'), params: (ws, w) => [ws, w.from, w.to] },
  // CVL-388 S15b: Traffic › Pages (pages-sql.mjs), views/exits/entries per page against its type.
  pages: { raw: PAGES_SQL, roll: pagesRollupSql('table'), params: (ws, w) => [ws, w.from, w.to] },
  // CVL-852 (owner 8 Nov: prod reads /page-detail from its rollup): one page's detail, [ws, from, to, path]; the window
  // carries the page (`path`: the pages read's top page, pageDetailPath), as /errors-rows' windows carry theirs.
  'page-detail': { raw: PAGE_DETAIL_SQL, roll: pageDetailRollupSql('table'), params: (ws, w) => [ws, w.from, w.to, w.path] },
  // CVL-914: over the points both sides still hold, past the 90-day sweep ($4: heatmapHeldFrom).
  'heatmap-pages': { raw: HEATMAP_META_HELD_SQL, roll: HEATMAP_META_HELD_ROLLUP_SQL, params: (ws, w) => [ws, w.from, w.to, heatmapHeldFrom(w.now)] },
  live: { raw: live(LIVE_SQL), roll: live(liveEventsRollupSql('table')), params: (ws) => [ws] },
  'session-countries': { raw: SESSION_COUNTRIES_SQL, roll: SESSION_COUNTRIES_ROLLUP_SQL, params: (ws, w) => [ws, w.from, w.to] },
  // CVL-388 S15a: Traffic › Sources, every (source, landing page); compared nightly once a site is at FLIP 2 (V389).
  sources: { raw: SOURCES_PARITY_RAW_SQL, roll: SOURCES_PARITY_ROLLUP_SQL, params: (ws, w) => [ws, w.from, w.to] },
  // CVL-388 S20-2: the Errors room, its real read raw vs from the flip-2 grains (compared only on a V389 site). The
  // rollup side's `estimated` (null when exact) is the reader's switch, not a figure: left out of the comparison.
  errors: { raw: `select x.blob::jsonb from (${ERRORS_ROOM_SQL}) x`,
    roll: `select x.blob::jsonb - 'estimated' from (${errorsRoomRollupSql('table')}) x`, params: (ws, w) => [ws, w.from, w.to] },
  // CVL-486 AC5: one page of one group of the room (/errors-rows), raw vs from the flip-2 grains; the window carries the
  // page ({ lane, group, offset }: errorsRowsPages). The rollup side keeps its `estimated`, for errorsParity to read.
  'errors-rows': { raw: `select x.blob::jsonb from (${ERRORS_ROWS_SQL}) x`,
    roll: `select x.blob::jsonb from (${errorsRowsRollupSql('table')}) x`,
    params: (ws, w) => [ws, w.from, w.to, w.lane ?? 'yours', w.group ?? 'main:new', w.offset ?? 0] },
  // CVL-388 QA-098: Recordings' "what they did" counts, raw vs the flip-2 grain `key_sessions` (compared only on a V389
  // site). `about` marks a cut sketch (an estimate), which the comparison then reports as a difference.
  'sessions-did': { raw: SESSIONS_DID_SQL, roll: sessionsDidRollupSql('table'), params: (ws, w) => [ws, w.from, w.to] },
  // CVL-947: every stored event-grain cell of the window against the writer's own re-derivation (GRAINS_RAW_SQL).
  grains: { raw: GRAINS_RAW_SQL, roll: GRAINS_ROLLUP_SQL, params: (ws, w) => [ws, w.from, w.to] },
};

/** `select (raw) raw, (rollup) roll` — one snapshot for both. */
export const paritySql = (endpoint) => {
  const e = PARITY_ENDPOINTS[endpoint];
  return `select (${e.raw.trim()}) raw, (${e.roll.trim()}) roll`;
};

/** The same statement with its parameters written in, for a transport that cannot bind them. */
export function inlineParams(sql, params) {
  const lit = (v) => {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'boolean' || typeof v === 'number') return String(v);
    return `'${String(v).replace(/'/g, "''")}'`;
  };
  return sql.replace(/\$(\d+)\b/g, (_, n) => {
    const i = Number(n) - 1;
    if (i >= params.length) throw new Error(`parity: $${n} has no value`);
    return lit(params[i]);
  });
}

/** The clock fields differ by construction; an `estimated` key that is null says nothing. */
export function stripVolatile(blob) {
  if (blob === null || typeof blob !== 'object') return blob;
  const out = { ...blob };
  delete out.at;
  if (out.estimated === null) delete out.estimated;
  return out;
}

/** Every field path where two JSON values differ, with both sides. */
export function jsonDiff(a, b, path = '') {
  if (Object.is(a, b)) return [];
  const isObj = (x) => x !== null && typeof x === 'object';
  if (Array.isArray(a) && Array.isArray(b)) {
    const out = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) out.push(...jsonDiff(a[i], b[i], `${path}[${i}]`));
    return out;
  }
  if (isObj(a) && isObj(b) && !Array.isArray(a) && !Array.isArray(b)) {
    const out = [];
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      out.push(...jsonDiff(a[k], b[k], path ? `${path}.${k}` : k));
    }
    return out;
  }
  return [{ path: path || '(root)', raw: a, roll: b }];
}

/**
 * CVL-388 S19a: the sketch's own error. A distinct count from a cut bottom-k sketch (SKETCH_K = 4096) is off by about
 * 1/sqrt(k) ≈ 1.6%; 5% is ~3 standard errors, plus 2 for the smallest counts.
 */
export const SKETCH_TOLERANCE = 0.05;
const withinSketch = (a, b) => typeof a === 'number' && typeof b === 'number'
  && Math.abs(a - b) <= Math.max(2, SKETCH_TOLERANCE * Math.max(Math.abs(a), Math.abs(b)));

/**
 * The parity diff (S19a, owner 2026-10-18): exact everywhere, except a field the rollup NAMES as estimated (`estimated`,
 * e.g. 'slowPages.visits' for every slowPages[i].visits), which may differ from the raw count by the sketch's error.
 * The raw read never estimates, so the list comes from the rollup side; anything it does not name stays exact.
 */
export function parityDiff(raw, roll) {
  const est = new Set(Array.isArray(roll?.estimated) ? roll.estimated : []);
  const r = stripVolatile(raw);
  const o = stripVolatile(roll);
  if (o && typeof o === 'object') delete o.estimated;
  return jsonDiff(r, o).filter((d) => !(est.has(d.path.replace(/\[\d+\]/g, '')) && withinSketch(d.raw, d.roll)));
}

/**
 * CVL-486 AC5: the gate's diff for the Errors room and its pages. The rollup's `estimated` is the reader's switch, not a
 * figure: 'zone' (a report zone not in whole hours) means the room reads raw there, so this rollup answer is never
 * served and is not compared (skipped, and said); 'issues' (a cut sketch) lets each number under `issues` differ by the
 * sketch's error, as parityDiff does for the fields a rollup names. Anything else is exact.
 */
export function errorsParity(raw, roll) {
  const estimated = roll && typeof roll === 'object' ? roll.estimated ?? null : null;
  if (estimated === 'zone') return { estimated, skipped: true, diff: [] };
  const o = stripVolatile(roll);
  if (o && typeof o === 'object') delete o.estimated;
  const diff = jsonDiff(stripVolatile(raw), o);
  return { estimated, skipped: false, diff: estimated === 'issues' ? diff.filter((d) => !(/^issues\[/.test(d.path) && withinSketch(d.raw, d.roll))) : diff };
}

/**
 * CVL-940 (owner accepted the late-change gap, 16 Nov; CVL-507 stands): the writer folds an hour once, so a visit that
 * changes after its hour was folded leaves that hour as it was folded. The nightly check names two such changes and
 * does not fail the night for them; any other difference fails it as before.
 *
 * SOURCE MOVED: every differing field is a count under a `channels` object, each such object adding up to the same
 * total on both sides (loads moved between channels, none came or went); alongside those counts, a moved load's own
 * `channel` name may differ too (slowPages' recent loads). The writer and the raw read name a load's channel by one
 * expression (eventChannelOf, from the visit's row), so only that row changing after the fold moves one.
 */
const CHANNEL_FIELD = /^(.*\.channels)\.[^.[\]]+$/;
const CHANNEL_NAME = /\.channel$/;
export function sourceMovedOnly(diff) {
  const net = new Map();
  for (const d of diff) {
    if (CHANNEL_NAME.test(d.path) && typeof d.raw === 'string' && typeof d.roll === 'string') continue;
    const m = CHANNEL_FIELD.exec(d.path);
    if (!m || ![d.raw, d.roll].every((v) => v === undefined || typeof v === 'number')) return false;
    net.set(m[1], (net.get(m[1]) ?? 0) + (d.raw ?? 0) - (d.roll ?? 0));
  }
  return net.size > 0 && [...net.values()].every((n) => n === 0);
}

/**
 * MARKED INTERNAL LATER (0486's documented gap). Which events the writer folded as external and raw now counts as
 * internal: per UTC hour and event key of report days [$2, $3], the stored 'key' rows against the events the writer had
 * folded (received through events_wm; ingest clamps occurred_at to 5 minutes past received_at, hence the floor). The
 * writer folds only external events, so a stored event raw no longer counts as external was marked internal after the
 * fold. `fits` when no hour holds fewer than raw and each hour holding more holds at most the events now internal in it;
 * `ids` names them: in each such hour and key, as many of its internal events as it is over, those that could have been
 * folded first, then those whose page and country cells hold a surplus (CVA-243, below), then the earliest received.
 * That is only who to try: a difference is explained when the endpoint's raw read, with exactly those events external
 * again (asFoldedSql), equals the stored answer. A wrong pick, or anything else wrong that day, fails as before.
 */
const LATE_EVENTS = `from events_v2 where workspace_id = $1 and received_at >= ${readDayStart('$2::date')} - interval '5 minutes'
    and received_at <= (select w from st) and occurred_at >= ${readDayStart('$2::date')} and occurred_at < ${readDayStart('$3::date + 1')}`;
/**
 * [removed when published: a note that named a real site or a private business detail]
 * ones when a signed-in browser posted many events in the same hours: events internal from the start (never folded)
 * came first.
 * 1. Could it have been folded? The writer folds events received more than 5 minutes ago (rollup-writer.mjs LAG), and a
 *    visit is marked internal by one of its own requests (0486). So a folded event was received more than 5 minutes
 *    before its visit's last event. A visit that starts signed in is marked by its first beacon (0486: the pageview
 *    carries no cookie; a beacon goes every 30 s, or when the page is hidden): none of it was folded. A minute is
 *    allowed for the request that marked it. The last event is read from the day's start on (BL #2678): every visit
 *    asked about has an event received since then, so its last one is too, and the read skips the older partitions.
 * 2. A folded event left its count in the stored 'path' and 'country' cells too, so an event whose page and country
 *    both hold more than raw now comes next. A bot report is counted in neither cell, so for one this says nothing (its
 *    partition is its own kind).
 * The re-read still decides.
 * ponytail: ranks by each cell's surplus, not decremented as picks use it; a full matching if the re-read keeps refusing.
 */
const surplus = (grain, key) => `${grain}_surplus as (select coalesce(s.hour, r.hour) as hour, coalesce(s.key, r.key) as key,
    coalesce(s.n, 0) - coalesce(r.n, 0) surplus
  from (select hour, k1 as key, sum(n)::int n from rollup_hour where workspace_id = $1 and grain = '${grain}'
      and ${hoursOf('$2::date', '$3::date')} group by 1, 2) s
  full join (select ${HOUR_BUCKET.of('occurred_at')} as hour, ${key} as key, count(*)::int n
      ${LATE_EVENTS} and not is_internal and event_key <> 'bot_filtered' group by 1, 2) r
    on r.hour = s.hour and r.key is not distinct from s.key)`;
export const LATE_INTERNAL_SQL = `with st as (select events_wm w from rollup_state where workspace_id = $1),
s as (select hour, k1 k, sum(n)::int n from rollup_hour where workspace_id = $1 and grain = 'key' and ${hoursOf('$2::date', '$3::date')} group by 1, 2),
r as (select ${HOUR_BUCKET.of('occurred_at')} as hour, event_key k, (count(*) filter (where not is_internal))::int ext,
    (count(*) filter (where is_internal))::int internal
  ${LATE_EVENTS} group by 1, 2),
c as (select coalesce(s.hour, r.hour) as hour, coalesce(s.k, r.k) k, coalesce(s.n, 0) - coalesce(r.ext, 0) over_raw,
    coalesce(r.internal, 0) internal
  from s full join r on r.hour = s.hour and r.k = s.k),
${surplus('path', 'path')},
${surplus('country', "coalesce(country, 'unknown')")},
visit_last as (select session_id, max(received_at) at from events_v2 where workspace_id = $1
    and received_at >= ${readDayStart('$2::date')} - interval '5 minutes'
    and session_id in (select session_id ${LATE_EVENTS} and is_internal) group by 1),
late as (select x.event_id from (select v.event_id, v.hour, v.k,
      row_number() over (partition by v.hour, v.k order by
        coalesce(v.received_at < vl.at - interval '4 minutes', false) desc,
        (coalesce(po.surplus, 0) > 0 and coalesce(co.surplus, 0) > 0) desc, v.received_at, v.event_id) rn
    from (select event_id, ${HOUR_BUCKET.of('occurred_at')} as hour, event_key k, session_id, path, coalesce(country, 'unknown') country,
        received_at
      ${LATE_EVENTS} and is_internal) v
    left join visit_last vl on vl.session_id = v.session_id
    left join path_surplus po on po.hour = v.hour and po.key is not distinct from v.path
    left join country_surplus co on co.hour = v.hour and co.key = v.country) x
  join c on c.hour = x.hour and c.k = x.k where x.rn <= c.over_raw)
select coalesce(bool_and(over_raw >= 0 and over_raw <= internal), true) fits, coalesce(sum(over_raw), 0)::int events,
  (count(distinct hour) filter (where over_raw <> 0))::int hours,
  (select coalesce(array_agg(event_id::text order by event_id), '{}') from late) ids from c`;

/** events_v2's columns but is_internal, read from the catalog at check time, so a column added later is carried. */
export const EVENTS_COLS_SQL = `select string_agg(quote_ident(attname), ', ' order by attnum) cols from pg_attribute
  where attrelid = 'public.events_v2'::regclass and attnum > 0 and not attisdropped and attname <> 'is_internal'`;
/**
 * An endpoint's raw read as the writer folded it: events_v2 stands in for the table (every raw read names it
 * unqualified), the same rows, with the events in $n (LATE_INTERNAL_SQL's `ids`) external again.
 */
export const asFoldedSql = (endpoint, cols, n) => `with events_v2 as not materialized (select ${cols},
    is_internal and not (event_id = any($${n}::uuid[])) as is_internal from public.events_v2)
  select (${PARITY_ENDPOINTS[endpoint].raw.trim()}) raw`;

/** CVL-852: the page whose detail parity compares for a window, from that window's raw /pages answer: its top page (null: none). */
export const pageDetailPath = (pages) => (Array.isArray(pages?.pages) && typeof pages.pages[0]?.path === 'string' ? pages.pages[0].path : null);

/** CVL-486 AC5 (Orch ruling (b)): from the room's raw counts, each non-empty group's first page and, past one page, its last. */
export function errorsRowsPages(room) {
  const pages = [];
  const add = (lane, group, n) => {
    if (!(n > 0)) return;
    pages.push({ lane, group, offset: 0 });
    const last = Math.floor((n - 1) / ERRORS_PAGE) * ERRORS_PAGE;
    if (last > 0) pages.push({ lane, group, offset: last });
  };
  for (const [lane, parts] of Object.entries(room?.groupCounts ?? {})) {
    for (const part of ['main', 'fold']) for (const [status, n] of Object.entries(parts?.[part] ?? {})) add(lane, `${part}:${status}`, n);
  }
  const piles = { ours: 'ours', browser: 'browser', network: 'network', byRule: 'by_rule', byYou: 'by_you' };
  for (const [key, group] of Object.entries(piles)) add('setAside', group, room?.setAsideReasons?.[key]);
  return pages;
}

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * The windows §4 names: the 14 latest single days (today and yesterday among them), the
 * last 7/14/30/60, Since, two custom ranges, and the period before each multi-day window.
 * `now` pins summaryWindow's "today" to the same clock.
 */
export function parityWindows({ today, firstDay, now }) {
  const w = [];
  for (let k = 0; k < 14; k++) w.push({ label: k === 0 ? 'today' : k === 1 ? 'yesterday' : `day-${k}`, from: addDays(today, -k), to: addDays(today, -k) });
  for (const n of [7, 14, 30, 60]) {
    w.push({ label: `last-${n}`, from: addDays(today, -(n - 1)), to: today });
    w.push({ label: `prior-${n}`, from: addDays(today, -(2 * n - 1)), to: addDays(today, -n) });
  }
  if (firstDay) w.push({ label: 'since', from: firstDay < today ? firstDay : today, to: today });
  w.push({ label: 'custom-a', from: addDays(today, -40), to: addDays(today, -25) });
  w.push({ label: 'custom-b', from: addDays(today, -100), to: addDays(today, -70) });
  return w.map((x) => ({ ...x, now }));
}

/** Every (endpoint, window) the gate compares; heatmap-pages also with no dates, and live once. */
export function parityCases(windows) {
  const cases = [];
  for (const w of windows) for (const endpoint of ['summary', 'analytics', 'paths', 'pages', 'heatmap-pages']) cases.push({ endpoint, window: w });
  cases.push({ endpoint: 'heatmap-pages', window: { label: 'dateless', from: null, to: null, now: windows[0]?.now } }); // CVL-914: its clock
  cases.push({ endpoint: 'live', window: { label: 'now', from: null, to: null } });
  return cases;
}
