// Daily rollups: the pieces the writer and every reader share
// (docs/design/app-audit-2026-09-30/ROLLUPS-DESIGN.md, PR 1). Plain .mjs, loaded by
// raw node and vendored to staging through rollup-sql.mjs.
//
// THE RULES ARE IMPORTED, NEVER COPIED: the channel ladder and the AI hosts
// (channel-sql.mjs), the dead-click answer window (live-sql.mjs), VERY_SLOW and
// the INP-to-spec filter (health-sql.mjs). The writer's version is a hash of the
// SQL built from them (rollup-write-sql.mjs), so a change to any rule makes every
// site rebuild before a reader trusts it.
import { AI_SOURCE_HOSTS, CAME_BACK_COLS, ENTRY_CHANNEL, eventChannelOf } from './channel-sql.mjs';
import { DEAD_CLICK_EMIT_DELAY_MS, DEAD_CLICK_RESPONSE_KEYS, DEAD_CLICK_SLACK_MS, deadClickNavigates, navigatesHref } from './live-sql.mjs';
import { INP_SPEC, VERY_SLOW } from './health-sql.mjs';
import { REPORT_TZ } from './report-tz-sql.mjs';
import { ROLLUP_V388 } from './rollup-flag.mjs';

export { AI_SOURCE_HOSTS, ENTRY_CHANNEL, INP_SPEC, VERY_SLOW, DEAD_CLICK_RESPONSE_KEYS, deadClickNavigates };

/* [removed when published: a note that named a real site or a private business detail] */
export const ROLLUP_TZ = 'Asia/Dubai';
/** D1: bottom-k sketches keep the 4,096 smallest hashes. */
export const SKETCH_K = 4096;
/** A slice stops this far behind the clock: ingest commits within it (F3). */
export const ROLLUP_LAG = '5 minutes';
/** Rows older than this many days are pruned (heatmap_all excepted). D13a: 731 = 24 months,
 *  the event retention, so archived months still read from rollups. */
export const ROLLUP_KEEP_DAYS = 731;

/**
 * CVL-582 S17c (owner B2): whether site `ws` has a month of events dropped from Postgres (events_archive_months, 0521;
 * read as cvl_dashboard, 0525). Its rollups are then the only copy of that month, so a read past the raw cap reads them.
 * `run(sql, params) → rows`. Before 0521 is applied there is no registry: false, and nothing ends the caller's transaction.
 */
export async function hasDroppedMonth(run, ws) {
  if (!(await run(`select to_regclass('public.events_archive_months') is not null as ok`, []))[0]?.ok) return false;
  return (await run(`select 1 from events_archive_months where workspace_id = $1 and state = 'dropped' limit 1`, [ws])).length > 0;
}

/**
 * CVL-582 S17c (review #1836): a raw read over a window that reaches a dropped month would count that month as zero and
 * say nothing. The readers that cannot take rollups there (the MCP's event tools, /page-flow, /heatmap-list,
 * /heatmap-evidence, cvl_kpi in another zone or with a filter) refuse instead, naming the months. `code` is 'archived'.
 */
/**
 * The one sentence every door says (review #1836 r2: never a 500, never "too many visits"), naming the months.
 * @param {string[]} months 'YYYY-MM'
 */
export function archivedLine(months) {
  const named = months.map((m) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }));
  return `This range reaches ${named.join(', ')}. Visits from then are archived, so they can't be counted here. Pick dates after that.`;
}

export class ArchivedWindow extends Error {
  /** @param {string[]} months */
  constructor(months) {
    super(archivedLine(months));
    this.name = 'ArchivedWindow';
    this.code = 'archived';
    this.months = months;
  }
}

/** A month can only be dropped once it is older than the hot window (13 months), so a window starting within the last
 *  year needs no look. */
export const ARCHIVE_LOOK_DAYS = 365;

/**
 * Throws ArchivedWindow when [from, to] (YYYY-MM-DD, inclusive; or full ISO times) overlaps one of site `ws`'s dropped
 * months. `run(sql, params) → rows`. Before 0521 is applied there is no registry: nothing to refuse.
 */
export async function refuseArchived(run, ws, from, to, now = new Date()) {
  // Review #1836 r2: an open window ("all time", or no end) reaches every month there is.
  const lo = String(from ?? '').slice(0, 10) || '1970-01-01';
  const hi = String(to ?? '').slice(0, 10) || now.toISOString().slice(0, 10);
  if (lo >= new Date(now.getTime() - ARCHIVE_LOOK_DAYS * 86_400_000).toISOString().slice(0, 10)) return;
  if (!(await run(`select to_regclass('public.events_archive_months') is not null as ok`, []))[0]?.ok) return;
  const months = (await run(
    `select to_char(month, 'YYYY-MM') as m from events_archive_months
      where workspace_id = $1 and state = 'dropped' and month <= $3::date and month + interval '1 month' > $2::date order by month`,
    [ws, lo, hi])).map((r) => r.m);
  if (months.length) throw new ArchivedWindow(months);
}

/**
 * CVL-582 S17c GATE 7b (owner Q56, default (a)): a reader with no window (all time: the funnel's filter values, the
 * public funnel link) counts from the month after the site's newest dropped month, and says so in one line. Null when
 * nothing of the site is archived (or before 0521). With a gap (an older live month between dropped ones) it still counts
 * from the newest dropped month on: one floor and one sentence, never a count that silently skips a hole (review of #2035).
 */
export async function archivedSince(run, ws) {
  if (!(await run(`select to_regclass('public.events_archive_months') is not null as ok`, []))[0]?.ok) return null;
  const [r] = await run(`select to_char(max(month) + interval '1 month', 'YYYY-MM') as m from events_archive_months
    where workspace_id = $1 and state = 'dropped'`, [ws]);
  return r?.m ? { month: r.m, line: archivedSinceLine(r.m) } : null;
}

/**
 * CVL-582 S17c GATE 8 (review #1836 r3 HIGH 2): the range is fine, but the window it is compared with (the same length
 * before it) reaches an archived month; "This range reaches …" would be false.
 * @param {string[]} months 'YYYY-MM'
 */
export function archivedComparisonLine(months) {
  const named = months.map((m) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }));
  return `The period this range is compared with reaches ${named.join(', ')}. Visits from then are archived, so there's nothing to compare it with. Pick later dates.`;
}

/** A refusal from a read of the window a range is compared with says the comparison's sentence; anything else is
 *  rethrown untouched. `.catch(asComparisonRefusal)` on that read (composeKpi, composeErrors). */
export function asComparisonRefusal(error) {
  if (error?.code === 'archived') error.message = archivedComparisonLine(error.months ?? []);
  throw error;
}

/** @param {string} month 'YYYY-MM' */
export function archivedSinceLine(month) {
  const named = new Date(`${month}-01T00:00:00Z`).toLocaleString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return `Counts from ${named} on. Visits before then are archived, so they aren't counted here.`;
}

/* [removed when published: a note that named a real site or a private business detail] */
export const localDay = (ts) => `((${ts}) at time zone '${ROLLUP_TZ}')::date`;
/* [removed when published: a note that named a real site or a private business detail] */
export const dayStart = (d) => `((${d})::timestamp at time zone '${ROLLUP_TZ}')`;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * daily tables have always used. HOUR_BUCKET is the UTC hour of the hourly tables (a timestamp without zone, read
 * as UTC wall clock), which readers group into days in the workspace's own timezone (K2). Each renders SQL:
 *   of(ts)       the bucket of a timestamptz
 *   start(b)     the instant bucket b starts;  next(b) the instant the bucket after b starts
 *   span(a, b)   from a's bucket to b's, in days (daily) or hours (hourly): a page move's reach
 *   never        the bucket of the all-time rows (heatmap_all)
 */
export const DAY_BUCKET = {
  of: localDay,
  start: (b) => dayStart(b),
  next: (b) => dayStart(`${b} + 1`),
  span: (a, b) => `${localDay(b)} - ${localDay(a)}`,
  never: "'-infinity'::date",
};
const utcHour = (ts) => `date_trunc('hour', (${ts}) at time zone 'UTC')`;
export const HOUR_BUCKET = {
  of: utcHour,
  start: (b) => `((${b}) at time zone 'UTC')`,
  next: (b) => `((${b}) + interval '1 hour') at time zone 'UTC'`,
  span: (a, b) => `(extract(epoch from ${utcHour(b)} - ${utcHour(a)}) / 3600)::int`,
  never: "'-infinity'::timestamp",
};

// ── K4: the readers' days ───────────────────────────────────────────────────
// [removed when published: a note that named a real site or a private business detail]
// the hourly tables and group them into days in the SITE's report zone (REPORT_TZ, which each executor turns
// into the zone's literal: report-tz-sql.mjs), so a UTC site's rollups answer as its raw reads do. An hour is
// one day's only when the zone's offset is whole hours (rollup-read.mjs reads raw otherwise).

/** The report-zone day of a timestamptz. */
export const readDay = (ts) => `((${ts}) at time zone ${REPORT_TZ})::date`;
/** The instant report day d (a date expression) starts. */
export const readDayStart = (d) => `((${d})::timestamp at time zone ${REPORT_TZ})`;
/** DAY_BUCKET in the report zone: what the readers' tail deltas (moves, friction) bucket by. */
export const READ_DAY_BUCKET = {
  of: readDay,
  start: (b) => readDayStart(b),
  next: (b) => readDayStart(`${b} + 1`),
  span: (a, b) => `${readDay(b)} - ${readDay(a)}`,
  never: "'-infinity'::date",
};
/** An hourly row's report day (`hour` is a UTC wall clock). */
export const hourDay = (h) => readDay(`(${h}) at time zone 'UTC'`);
/** Report day d's first hour, as the hourly tables store hours. */
export const dayHour = (d) => `(${readDayStart(d)} at time zone 'UTC')`;
/**
 * The hours of report days f through t (`col`: the hour column). ponytail: in a half-hour zone (Kolkata) the
 * bounds fall mid-hour and an hour row is in or out whole; reads with a raw fallback skip such zones (hourAligned).
 */
export const hoursOf = (f, t, col = 'hour') => `${col} >= ${dayHour(f)} and ${col} < ${dayHour(`${t} + 1`)}`;
/**
 * Whether every UTC hour falls inside one day of `zone` (K4): its offset, in winter and in summer, is whole hours.
 * ponytail: checked at this year's Jan 1 and Jul 1; a zone that moved to a half-hour offset in some other year
 * would read its rollups for those days off by the half hour. Such a zone reads raw (rollup-read.mjs, kpi-sql.mjs).
 */
const offsetMinutes = (zone, at) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric',
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at).map((x) => [x.type, x.value]));
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - at) / 60_000;
};
export const hourAligned = (zone) => {
  try {
    const y = new Date().getUTCFullYear();
    return [Date.UTC(y, 0, 1), Date.UTC(y, 6, 1)].every((at) => offsetMinutes(zone, at) % 60 === 0);
  } catch {
    return false;
  }
};

/** Whether the report zone's offset is whole hours now (K4): an hour row is then one report day's. */
export const HOUR_ALIGNED_SQL = `(extract(epoch from (now() at time zone ${REPORT_TZ}) - (now() at time zone 'UTC'))::int % 3600 = 0)`;

/* [removed when published: a note that named a real site or a private business detail] */
export const sthruHour = (sthru) => `(${dayStart(`${sthru} + 1`)} at time zone 'UTC')`;

// ── D1: bottom-k distinct counts ────────────────────────────────────────────

/** The 64-bit hash a sketch stores for one id. */
export const sketchHash = (expr) => `hashtextextended((${expr})::text, 0)`;

/** [ids, cut] aggregate expressions over a hash expression: the k smallest distinct, sorted. */
export const sketchAgg = (h, k = SKETCH_K) => [
  `(array_agg(distinct ${h} order by ${h}) filter (where ${h} is not null))[1:${k}]`,
  `(count(distinct ${h}) > ${k})`,
];

/** [ids, cut] of the union of two stored sketches — what an upsert-add writes. */
export const sketchMerge = (a, b, k = SKETCH_K, aCut = 'false', bCut = 'false') => {
  const both = `coalesce(${a}, '{}'::bigint[]) || coalesce(${b}, '{}'::bigint[])`;
  return [
    `(select array_agg(h order by h) from (select distinct h from unnest(${both}) h order by h limit ${k}) z)`,
    `(${aCut} or ${bCut} or (select count(distinct h) > ${k} from unnest(${both}) h))`,
  ];
};

/**
 * Aggregate: the distinct count of hashes `h`, each carrying `c` (the row it came from was cut).
 * No cut anywhere: exact, count(distinct). Otherwise the KMV estimate (k−1)/u(k), u being the
 * k-th smallest distinct hash mapped onto (0, 1).
 */
export const sketchCountAgg = (h, c, k = SKETCH_K) => `(case when coalesce(bool_or(${c}), false)
    then coalesce(round(${k - 1}::numeric * 18446744073709551616
      / (((array_agg(distinct ${h} order by ${h}) filter (where ${h} is not null))[${k}])::numeric
         + 9223372036854775808))::bigint, count(distinct ${h}))
    else count(distinct ${h}) end)`;

/** sketchCountAgg over every (h, c) row `src` yields. */
export const sketchCount = (src, k = SKETCH_K) => `(select ${sketchCountAgg('h', 'c', k)} from (${src}) z)`;

/** The rows behind a sketch figure: (h, c) for every stored hash, a null-ids row kept for its flag. */
export const sketchRows = (alias) => `${alias} left join lateral unnest(${alias}.ids) h on true`;

/**
 * CTE `st (w, sthru, hw)`: the events watermark, the last complete visit day and the heatmap
 * watermark a read is pinned to. 'params' (PR 2) binds them, read in the same REPEATABLE READ
 * transaction as the data; 'table' reads rollup_state inside the statement (the parity check).
 * A missing value reads as -infinity: everything comes from raw rows.
 */
export const stateCte = (form, p = {}) => (form === 'table'
  ? `st as (select coalesce(s.events_wm, '-infinity'::timestamptz) w, coalesce(s.sessions_through, '-infinity'::date) sthru,
      coalesce(s.heatmap_wm, '-infinity'::timestamptz) hw
    from (select 1) one left join rollup_state s on s.workspace_id = $1)`
  : `st as (select coalesce(${p.w ?? 'null'}::timestamptz, '-infinity'::timestamptz) w,
      coalesce(${p.sthru ?? 'null'}::date, '-infinity'::date) sthru, coalesce(${p.hw ?? 'null'}::timestamptz, '-infinity'::timestamptz) hw)`);

/** A JSON array of the figures that are estimates, or null: PR 2 shows "about N · estimated". */
export const estimatedJson = (pairs) => `(select json_agg(x order by x) from (values ${pairs
  .map(([name, flag]) => `('${name}', coalesce(${flag}, false))`).join(', ')}) e(x, est) where est)`;

/** Whether any row behind a count was cut — the figure is then an estimate. */
export const sketchCut = (src) => `(select coalesce(bool_or(c), false) from (${src}) z)`;

// ── D4: exact percentiles ──────────────────────────────────────────────────

export const VITAL_METRICS = ['lcp', 'fcp', 'ttfb', 'inp', 'cls'];

/** ceil(v/100) for the millisecond vitals, ceil(v×100) for CLS: every line on an edge. */
export const vitalBucket = (metric, v) =>
  `(case when ${metric} = 'cls' then ceil((${v}) * 100) else ceil((${v}) * 0.01) end)`;

/** The good and poor lines of /analytics' vitalsRatings, as bucket edges. */
export const VITAL_RATING_BUCKETS = { lcp: [25, 40], inp: [2, 5], cls: [10, 25], fcp: [18, 30], ttfb: [8, 18] };

/** Engaged time buckets by the second. */
export const engagedBucket = (v) => `ceil((${v})::numeric * 0.001)`;

/**
 * CTEs ending in `${q}_res (g, p)`: percentile_cont(p) of every group, bit for bit.
 *   buckets    SQL yielding (g, b numeric, n) — rows may repeat; a null b is a present-but-null value
 *   values     SQL yielding (g, b numeric, v float8, n), joined to the target buckets, or
 *   valuesFor  t => SQL yielding (v float8, n) for ONE target bucket row t (t.g, t.b), run per
 *              target bucket — so a read seeks the one or two buckets it needs and never the rest
 * Values sort by bucket, then by their float8 — the order percentile_cont sorts in, because the
 * bucket is monotone in the value. h = p·(N−1); the answer is v⌊h⌋ + (h−⌊h⌋)·(v⌈h⌉ − v⌊h⌋).
 */
export const percentileCtes = (q, { buckets, values = '', valuesFor = null, p }) => `${q}_b as (select g, b, sum(n) n from (${buckets}) z
    where b is not null group by g, b having sum(n) > 0),
${q}_c as (select g, b, n, sum(n) over (partition by g order by b rows between unbounded preceding and current row) - n bef,
    sum(n) over (partition by g) tot from ${q}_b),
${q}_r as (select g, h, floor(h)::bigint lo, ceil(h)::bigint hi
  from (select distinct g, ${p}::float8 * (tot - 1)::float8 h from ${q}_c) z),
-- The target buckets, from each bucket row's own tot: the ranks ${q}_r holds per group, with no join back to it. The
-- [removed when published: a note that named a real site or a private business detail]
-- buckets × 35 day groups, ~0.13 s).
${q}_t as (select g, b, bef from (select g, b, n, bef, floor(h)::bigint lo, ceil(h)::bigint hi
    from (select g, b, n, bef, ${p}::float8 * (tot - 1)::float8 h from ${q}_c) c0) c
  where (lo >= bef and lo < bef + n) or (hi >= bef and hi < bef + n)),
${q}_v as (select t.g, t.b, t.bef, v.v, sum(v.n) n from ${valuesFor
    ? `${q}_t t cross join lateral (${valuesFor('t')}) v`
    : `(${values}) v join ${q}_t t on t.g is not distinct from v.g and t.b = v.b`}
  where v.v is not null group by 1, 2, 3, 4),
${q}_vc as (select g, v, n, bef + sum(n) over (partition by g, b order by v rows between unbounded preceding and current row) - n vbef
  from ${q}_v),
${q}_res as (select r.g, case when r.hi > r.lo then x.lo_v + ((r.h - floor(r.h)) * (x.hi_v - x.lo_v)) else x.lo_v end p
  from ${q}_r r cross join lateral (select
    (select vc.v from ${q}_vc vc where vc.g is not distinct from r.g and r.lo >= vc.vbef and r.lo < vc.vbef + vc.n) lo_v,
    (select vc.v from ${q}_vc vc where vc.g is not distinct from r.g and r.hi >= vc.vbef and r.hi < vc.vbef + vc.n) hi_v) x)`;

// ── F9: the event keys, by skip scan ───────────────────────────────────────

/**
 * Recursive CTE `name(key)`: every event key of workspace $1 received after `bound`, one
 * descent of idx_events_v2_ws_key_time per key (funnel-keys-sql.mjs). Reading
 * `event_key = any(keys) and received_at > bound` then seeks per key instead of walking the
 * partition. Needs `with recursive`.
 */
export const keysCte = (name, bound) => `${name}(key) as (
  (select event_key from events_v2 where workspace_id = $1 and received_at > ${bound} order by event_key limit 1)
  union all
  select (select e.event_key from events_v2 e where e.workspace_id = $1 and e.event_key > ${name}.key
      and e.received_at > ${bound} order by e.event_key limit 1)
    from ${name} where ${name}.key is not null)`;
export const keysOf = (name) => `array(select key from ${name} where key is not null)`;

// ── the channel ladder over stored columns ─────────────────────────────────

/**
 * ai_tag: whether a session's utm source is an AI host, by ENTRY_CHANNEL itself — the ladder run
 * with no channel of its own answers 'llm_referral' exactly when the tag test passes.
 */
export const aiTag = (utmSource) =>
  `((select ${ENTRY_CHANNEL} from (select null::text entry_channel, ${utmSource} entry_utm_source${CAME_BACK_COLS}) ai_z) = 'llm_referral')`;
/** ENTRY_CHANNEL rebuilt from (entry_channel, ai_tag): an AI host stands in for a tagged source. */
export const channelOf = (channel, tag) =>
  `(select ${ENTRY_CHANNEL} from (select ${channel} entry_channel,
     case when ${tag} then '${AI_SOURCE_HOSTS[0]}' end entry_utm_source${CAME_BACK_COLS}) ch_z)`;

// ── session-context grains: contribution at HI minus contribution at LO ─────

const LOOK_BACK = `interval '${DEAD_CLICK_EMIT_DELAY_MS + DEAD_CLICK_SLACK_MS} milliseconds'`;
const answerWindow = (r, f) => `${r}.occurred_at >= ${f}.occurred_at - ${LOOK_BACK}
        and ${r}.occurred_at <= ${f}.occurred_at + interval '${DEAD_CLICK_SLACK_MS} milliseconds'`;

/** Whether friction event `c` counts once every event received by `x` is in (fev in ANALYTICS_SQL). */
/** `swipe` (CVL-388 S5): a dead swipe, like a rage click, is never answered. */
export const frictionCounted = (c, x, swipe = false) => `(${c}.received_at <= ${x} and (${c}.event_key ${swipe ? "in ('rageclick', 'dead_swipe')" : "= 'rageclick'"} or not exists (
      select 1 from events_v2 r where r.workspace_id = $1 and r.session_id = ${c}.session_id
        and r.event_id <> ${c}.event_id and r.event_key in (${DEAD_CLICK_RESPONSE_KEYS})
        and ${answerWindow('r', c)}
        and r.received_at <= ${x} and r.received_at >= ${c}.occurred_at - ${LOOK_BACK} - interval '5 minutes')))`;

/**
 * CTE `${q}`: every friction event whose count differs between "received by lo" and "received
 * by hi", with delta +1 / -1. New rage and dead clicks, and older dead clicks a newly received
 * response now answers — the response itself may be the owner's own (ANALYTICS_SQL does not
 * filter responses on is_internal). The writer passes (W, now − 5 min); a reader (W, infinity).
 */
/** `swipe` (CVL-388 S5): dead swipes join as stuck clicks (dead_click); the writer passes its own rule, readers the flag. */
export const frictionDeltaCtes = (q, lo, hi, B = DAY_BUCKET, swipe = ROLLUP_V388) => `${q}_new as (select e.event_id, e.event_key, e.session_id, e.path,
    e.occurred_at, e.received_at, e.device_type, e.country, e.is_internal, e.properties->'elements'->0->>'text' tx,
    e.properties->'elements'->0->>'href' href
  from events_v2 e where e.workspace_id = $1
    and e.event_key in ('dead_click', 'rageclick', ${swipe ? "'dead_swipe', " : ''}${DEAD_CLICK_RESPONSE_KEYS})
    and e.received_at > ${lo} and e.received_at <= ${hi}),
${q}_cand as (select event_id, event_key, session_id, path, occurred_at, received_at, device_type, country, tx
    from ${q}_new where event_key in ('dead_click', 'rageclick'${swipe ? ", 'dead_swipe'" : ''}) and not is_internal
      -- A dead click on a navigating link is answered at every receipt time (live-sql.mjs).
      and not (event_key = 'dead_click' and ${navigatesHref('href')})
  union all
  select f.event_id, f.event_key, f.session_id, f.path, f.occurred_at, f.received_at, f.device_type, f.country,
      f.properties->'elements'->0->>'text'
    from events_v2 f where f.workspace_id = $1 and f.event_key = 'dead_click' and not f.is_internal
      and not ${deadClickNavigates('f')}
      and f.received_at <= ${lo}
      -- An answer comes at most SLACK after its click, and the click arrived at most 5 minutes
      -- before it occurred (ingest's clamp): the floor drops no click and skips older months.
      and f.received_at >= (select min(r.occurred_at) from ${q}_new r where r.event_key in (${DEAD_CLICK_RESPONSE_KEYS}))
        - interval '${DEAD_CLICK_SLACK_MS} milliseconds' - interval '5 minutes'
      and f.session_id = any(array(select distinct r.session_id from ${q}_new r
        where r.event_key in (${DEAD_CLICK_RESPONSE_KEYS}) and r.session_id is not null))
      and exists (select 1 from ${q}_new r where r.event_key in (${DEAD_CLICK_RESPONSE_KEYS})
        and r.session_id = f.session_id and r.event_id <> f.event_id and ${answerWindow('r', 'f')})),
${q} as (select ${swipe
    // A dead swipe is counted as a stuck click (dead_click) from here on.
    ? "c.event_id, case when c.event_key = 'dead_swipe' then 'dead_click' else c.event_key end event_key, c.session_id, c.path, c.occurred_at, c.received_at, c.device_type, c.country, c.tx"
    : 'c.*'}, ${B.of('c.occurred_at')} d, left(c.tx, 90) el,
    ${frictionCounted('c', hi, swipe)}::int - ${frictionCounted('c', lo, swipe)}::int delta
  from ${q}_cand c)`;

/**
 * CTE `${q} (d, path, nxt, span, n)`: page-to-page moves of every session that received a
 * pageview in (lo, hi], at hi minus at lo. A move belongs to its FROM view's day; span is the
 * days (hours, in the hourly tables) to the TO view. lead() runs over the session's whole history (non-internal pageviews,
 * ties on event_id), so a reader keeping day in [f, t] and day + span <= t gets exactly the
 * in-window lead() of PATHS_SQL. Pageviews with no session are one partition there too.
 *
 * CVL-846 S2 (B2), `sinceSessionStart` (a read twin only; the writer and /paths pass nothing, so their SQL is unchanged):
 * the session's whole history is read from its own start, not from July. Ingest creates a visit's sessions row from
 * its first event (started_at = that event's occurred_at, at most its receipt + 5 minutes; never moved later), so no
 * page view of the visit was received before started_at − 5 minutes. Two days of slack: sessionizing is best-effort, so
 * if a visit's first request failed to sessionize a later one creates the row, and a tracker sid lives under 24 h
 * (Free Pane, #2491 review). events_v2 is partitioned by received_at, so the older partitions are skipped. A tail visit
 * with no sessions row keeps no bound (-infinity).
 */
export const moveDeltaCtes = (q, lo, hi, B = DAY_BUCKET, { sinceSessionStart = false } = {}) => `${q}_s as (select distinct session_id from events_v2
  where workspace_id = $1 and event_key = 'pageview' and not is_internal
    and received_at > ${lo} and received_at <= ${hi}),${sinceSessionStart ? `
${q}_lo as (select case when count(*) filter (where s.session_id is null) > 0 then '-infinity'::timestamptz
      else coalesce(min(s.started_at), 'infinity'::timestamptz) - interval '2 days' end lo
  from (select session_id from ${q}_s where session_id is not null) t
  left join sessions s on s.workspace_id = $1 and s.session_id = t.session_id),` : ''}
${q}_pv as (select e.session_id, e.path, e.occurred_at, e.event_id, e.received_at from events_v2 e
    where e.workspace_id = $1 and e.event_key = 'pageview' and not e.is_internal and e.received_at <= ${hi}
      and e.session_id = any(array(select session_id from ${q}_s where session_id is not null))${sinceSessionStart ? `
      and e.received_at >= (select lo from ${q}_lo)` : ''}
  union all
  select e.session_id, e.path, e.occurred_at, e.event_id, e.received_at from events_v2 e
    where e.workspace_id = $1 and e.event_key = 'pageview' and not e.is_internal and e.received_at <= ${hi}
      and e.session_id is null and exists (select 1 from ${q}_s where session_id is null)),
${q}_m as (select ${B.of('occurred_at')} d, path, nxt, ${B.span('occurred_at', 'nxt_at')} span, c
  from (select path, occurred_at, 1 c, lead(path) over w nxt, lead(occurred_at) over w nxt_at
          from ${q}_pv window w as (partition by session_id order by occurred_at, event_id)
        union all
        select path, occurred_at, -1, lead(path) over w, lead(occurred_at) over w
          from ${q}_pv where received_at <= ${lo} window w as (partition by session_id order by occurred_at, event_id)) x
  where nxt is not null and nxt <> path),
${q} as (select d, path, nxt, span, sum(c) n from ${q}_m group by 1, 2, 3, 4 having sum(c) <> 0)`;

/** A stored slow-load sample `x` with its 'd' as the report-zone day of its 't' (K4). */
export const sampleDayIn = (x) => `(${x} || jsonb_build_object('d', to_char(to_timestamp((${x}->>'t')::bigint / 1000000.0) at time zone ${REPORT_TZ}, 'YYYY-MM-DD')))`;

/** A stored row's instant: epoch microseconds, exact for a timestamptz. */
export const epochUs = (ts) => `(extract(epoch from ${ts}) * 1000000)::bigint`;

/** health-sql.mjs's INP filter, on a row alias: an INP counts only when measured to the spec. */
export const inpSpecOf = (e) => `(${INP_SPEC.replace(/\bproperties\b/g, `${e}.properties`)})`;

/**
 * A slow load as vital_page.latest stores it (its 'd' a writer day), and as srecent's json reads it back (`tz`:
 * the reader's report zone, K4; a stored sample's 'd' is re-derived from its 't' with sampleDayIn).
 */
export const slowLoadJson = (e, tz = `'${ROLLUP_TZ}'`) => `jsonb_build_object('t', ${epochUs(`${e}.occurred_at`)}, 'id', ${e}.event_id, 's', ${e}.session_id,
    'd', to_char(${e}.occurred_at at time zone ${tz}, 'YYYY-MM-DD'),
    'dv', ${e}.device_type, 'co', ${e}.country, 'ch', ${eventChannelOf(e)}, 'city', ${e}.properties->>'city',
    'sr', ${e}.properties->>'slowest_resource_ms', 'lt', ${e}.properties->>'long_task_ms',
    'rb', ${e}.properties->>'resource_bytes', 'rc', ${e}.properties->>'resource_count',
    'lcp', ${e}.properties->>'lcp', 'fcp', ${e}.properties->>'fcp', 'ttfb', ${e}.properties->>'ttfb',
    'inp', case when ${inpSpecOf(e)} then ${e}.properties->>'inp' end, 'cls', ${e}.properties->>'cls')`;

/**
 * The measures a web_vitals row counts toward, as a lateral set `vm(m)`: a key present, and for
 * INP the spec mark (HEALTH_VITALS_CTES counts nInp and its p75 over `inp_spec` rows only).
 */
export const vitalsOf = (e) => `(select m from unnest(array[${VITAL_METRICS.map((m) => `'${m}'`).join(', ')}]) m
    where case when m = 'inp' then ${inpSpecOf(e)} else ${e}.properties ? m end)`;

/** An INP reading taken the old way: counted apart (nInpOld) and read nowhere else. */
export const inpOldOf = (e) => `(${e}.properties ? 'inp' and not ${inpSpecOf(e)})`;

/** exc_env's two splits of an exception row: browser and version, and OS. */
export const excEnvOf = (e) => `(values
      ('b', coalesce(nullif(trim(concat(${e}.properties->>'browser', ' ', ${e}.properties->>'browser_version')), ''), 'unknown')),
      ('o', coalesce(${e}.properties->>'os', 'unknown')))`;

/** slow_split's three splits of a load. */
export const slowSplitOf = (e) => `(values ('devices', coalesce(${e}.device_type, 'unknown')),
      ('countries', coalesce(${e}.country, 'unknown')), ('channels', coalesce(${eventChannelOf(e)}, 'unknown')))`;

/** The lines sover counts against in HEALTH_PAGES_CTES (pinned by rollup-parity.test.ts); INP to the spec only. */
export const OVER_LINES = [['LCP', 'lcp', 4000], ['INP', 'inp', 500], ['CLS', 'cls', 0.25], ['FCP', 'fcp', 3000], ['TTFB', 'ttfb', 1800]];
export const overOf = (e) => `(values ${OVER_LINES.map(([n, m, v]) =>
  `('${n}', ${m === 'inp' ? `${inpSpecOf(e)} and ` : ''}(${e}.properties->>'${m}')::numeric > ${v})`).join(', ')})`;
