// CVL-863 PR1b: how a read takes a site's page-speed readings from rollup_vitals_day (0605) plus raw events_v2: the
// digest's slower-pages read (packages/db digest-detect-vitals.ts) and the page-speed tool (cvl_page_speed). The writer's
// statements are in rollup-vitals.mjs.

/** The days kept: a monthly review's window (31) and its edges. Older rows go at the prune; the marker stays. */
export const VITALS_KEEP_DAYS = 35;
/** THE MARKER, not a reading: one row per site whose day is the first UTC day the table holds in full (0605). */
export const VITALS_MARKER = 'from';
/** The three metrics, one row each per reading that carries it as a JSON number. */
export const METRICS = `(values ('lcp'), ('cls'), ('inp')) m(metric)`;

/**
 * The readings a read takes, as CTEs ending in `vz(path, metric, day, value, n)`: every not-internal reading that
 * occurred in [lo, hi), one row per metric. Whole UTC days from the site's marker on and inside the days kept come
 * from rollup_vitals_day (what the writer folded, received at or before the events watermark) plus those days' readings
 * received after it; the rest of the window is read raw whole, by occurred_at: the days the table does not hold in full
 * (before the marker or past the prune) and a window edge that is part of a day. A site whose rollup is not ready at an
 * accepted version (and not held, CVL-485), or that has no marker, is read raw whole. Each raw part ends in a condition on
 * the bounds alone, which Postgres checks once before it scans: a part with nothing to read reads no event (without it,
 * the scan runs and drops every row). `ws`, `lo`, `hi` and `versions` are SQL
 * expressions (parameters): the site, the window's timestamptz bounds and the accepted event versions (int[]).
 */
export function vitalsReadings(ws, lo, hi, versions) {
  const raw = (where) => `select coalesce(e.path, '/'), m.metric, (e.occurred_at at time zone 'UTC')::date,
         (e.properties->>m.metric)::double precision, 1
    from events_v2 e cross join ${METRICS}
   where e.workspace_id = ${ws} and e.event_key = 'web_vitals' and not e.is_internal
     and jsonb_typeof(e.properties->m.metric) = 'number' and e.received_at >= ${lo} - interval '5 minutes'
     and ${where}`;
  return `vst as (select coalesce((select s.events_wm from rollup_state s where s.workspace_id = ${ws} and s.status = 'ready'
    and (s.events_v = any(${versions}) or s.held_since is not null)), '-infinity'::timestamptz) w),
vmark as (select coalesce((select r.day from rollup_vitals_day r where r.workspace_id = ${ws}
    and r.metric = '${VITALS_MARKER}'), 'infinity'::date) d),
vdays as (select v.d0, greatest(v.d0, v.d1) d1 from (select
    case when (select w from vst) = '-infinity'::timestamptz then 'infinity'::date else greatest((select d from vmark),
      (((${lo}) - interval '1 microsecond') at time zone 'UTC')::date + 1,
      (now() at time zone 'UTC')::date - ${VITALS_KEEP_DAYS - 2}) end d0,
    ((${hi}) at time zone 'UTC')::date d1) v),
vb as (select (d0::timestamp at time zone 'UTC') s0, (d1::timestamp at time zone 'UTC') s1 from vdays),
vz (path, metric, day, value, n) as (
  select r.path, r.metric, r.day, r.value, r.n from rollup_vitals_day r
   where r.workspace_id = ${ws} and r.metric <> '${VITALS_MARKER}'
     and r.day >= (select d0 from vdays) and r.day < (select d1 from vdays)
  union all
  ${raw(`e.received_at > (select w from vst) and e.occurred_at >= (select s0 from vb) and e.occurred_at < (select s1 from vb)
     and (select s0 from vb) < (select s1 from vb)`)}
  union all
  ${raw(`e.occurred_at >= ${lo} and e.occurred_at < least(${hi}, (select s0 from vb))
     and ${lo} < least(${hi}, (select s0 from vb))`)}
  union all
  ${raw(`e.occurred_at >= greatest(${lo}, (select s1 from vb)) and e.occurred_at < ${hi}
     and greatest(${lo}, (select s1 from vb)) < ${hi}`)})`;
}

/**
 * percentile_cont(f) per group without laying the readings out: `src` selects the group's `keys`, `value` and `n` (how
 * many readings had it). In value order, the running count finds the readings at percentile_cont's two positions
 * (floor and ceil of f * (count - 1), from 0), and the same interpolation joins them, so the result is the raw one.
 * Only distinct values are sorted. Returns the keys, `n` (the group's readings) and `p`.
 */
export function vitalsPercentile(src, keys, f) {
  const pos = `(${f}::float8 * (t - 1))`;
  const at = (k) => `min(value) filter (where c >= ${k}(${pos}) + 1)`;
  return `select ${keys}, max(t)::int n, ${at('floor')} + (${at('ceil')} - ${at('floor')}) * max(${pos} - floor(${pos})) p
  from (select ${keys}, value, sum(n) over (partition by ${keys} order by value) c, sum(n) over (partition by ${keys}) t
          from (select ${keys}, value, sum(n) n from (${src}) s0 group by ${keys}, value) s1) s2
 group by ${keys}`;
}
