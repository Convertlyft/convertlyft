import { REPORT_TZ } from './report-tz-sql.mjs';
import { notLocalFile } from './summary-sql.mjs'; // CVL-763 follow-up (UX review row 4): a local file is no page
import { eventChannelCol } from './channel-sql.mjs';
// SITE HEALTH'S PART OF THE /analytics READ. ANALYTICS_SQL (live-sql.mjs) splices
// these in: the vitals CTEs where `vit` was, the slow-page CTEs after `exc`, and
// the fields between `outbound` and `contactDaily`. Moved out with the Site health
// redesign (app audit 2026-09-30) to keep live-sql.mjs under 500 lines; the SQL is
// unchanged by the move. Plain .mjs, loaded by raw node: live-sql.mjs imports it
// and the staging web bundle takes it (scripts/staging-bundle.mjs).

// INP MEASURED THE CURRENT WAY ONLY (Site health redesign, app audit
// 2026-09-30). The tag marks every INP it measures to the spec with
// `inp_spec` (packages/tracker/src/tracker.ts, CVL-142); rows without it were
// the worst of all events and read 2-4.6x high, and the tracker's rule is never
// to blend the two. Every INP read below goes through this filter; the rows it
// leaves out are counted (`nInpOld`) so the page can say so.
export const INP_SPEC = `properties ? 'inp_spec'`;

// One page load is "very slow" (the page says "poor") when any vital it
// reported is past Google's poor line — the same thresholds as `vitalsRatings`
// below and VITAL_LIMITS in src/dashboard/internals/healthReport.js.
export const VERY_SLOW = `((properties->>'lcp')::numeric > 4000 or (properties->>'fcp')::numeric > 3000
      or (properties->>'ttfb')::numeric > 1800 or (${INP_SPEC} and (properties->>'inp')::numeric > 500)
      or (properties->>'cls')::numeric > 0.25)`;

/** Every web_vitals row in the window (`vit`, from `ev` and its received_at floor) and its daily p75s (`vd`). */
export const HEALTH_VITALS_CTES = `vit as (select * from ev where event_key = 'web_vitals'),
vd as (select (occurred_at at time zone ${REPORT_TZ})::date d,
    percentile_cont(0.75) within group (order by (properties->>'lcp')::numeric) filter (where properties ? 'lcp') lcp,
    percentile_cont(0.75) within group (order by (properties->>'inp')::numeric) filter (where ${INP_SPEC}) inp,
    percentile_cont(0.75) within group (order by (properties->>'cls')::numeric) filter (where properties ? 'cls') cls,
    percentile_cont(0.75) within group (order by (properties->>'fcp')::numeric) filter (where properties ? 'fcp') fcp,
    percentile_cont(0.75) within group (order by (properties->>'ttfb')::numeric) filter (where properties ? 'ttfb') ttfb,
    -- Each day's own count per measure, so one load is not read like three hundred.
    json_build_object('lcp', count(*) filter (where properties ? 'lcp'), 'inp', count(*) filter (where ${INP_SPEC}),
      'cls', count(*) filter (where properties ? 'cls'), 'fcp', count(*) filter (where properties ? 'fcp'),
      'ttfb', count(*) filter (where properties ? 'ttfb')) n
  from vit group by 1),`;

/** The six pages with the most poor loads, each with its own splits and most recent loads. */
export const HEALTH_PAGES_CTES = `-- SITE HEALTH'S SLOW PAGES, EACH WITH ITS OWN LOADS (fix batch modules 3-4,
-- app audit 2026-09-30). The drill-down under each row used to be rebuilt in
-- the browser from the 200 most recent very slow loads SITE-WIDE, so its splits
-- [removed when published: a note that named a real site or a private business detail]
-- "By device") and a quieter page could get none at all. Now every split is
-- counted over ALL of that page's very slow loads in the window, so it adds up
-- to the row, and the list of loads is that page's own most recent five.
-- Bounded twice: \`vit\` comes from \`ev\`, which carries the received_at floor,
-- and only the six listed pages' slow loads are read; the list is LIMITed per page.
sp as (select path, count(*) n, count(*) filter (where ${VERY_SLOW}) poor,
    count(distinct session_id) filter (where ${VERY_SLOW}) visits
  from vit where path is not null and ${notLocalFile('path')} group by path
  having count(*) filter (where ${VERY_SLOW}) > 0
  order by 3 desc, path limit 6),
slow as (select v.path, v.occurred_at, v.session_id, v.event_id, v.device_type, v.country, ${eventChannelCol('v')}, v.properties
  from vit v join sp on sp.path = v.path where ${VERY_SLOW}),
sdim as (select path, 'devices' dim, coalesce(device_type, 'unknown') k, count(*) c from slow group by 1, 3
  union all select path, 'countries', coalesce(country, 'unknown'), count(*) from slow group by 1, 3
  union all select path, 'channels', coalesce(channel_type, 'unknown'), count(*) from slow group by 1, 3),
-- Which vital went over the poor line, per page. A load can cross more than one.
sover as (select path, jsonb_strip_nulls(jsonb_build_object(
    'LCP', nullif(count(*) filter (where (properties->>'lcp')::numeric > 4000), 0),
    'INP', nullif(count(*) filter (where ${INP_SPEC} and (properties->>'inp')::numeric > 500), 0),
    'CLS', nullif(count(*) filter (where (properties->>'cls')::numeric > 0.25), 0),
    'FCP', nullif(count(*) filter (where (properties->>'fcp')::numeric > 3000), 0),
    'TTFB', nullif(count(*) filter (where (properties->>'ttfb')::numeric > 1800), 0))) j
  from slow group by path),
srecent as (select * from (select s.*,
    row_number() over (partition by path order by occurred_at desc, session_id, event_id) rn from slow s) z
  where rn <= 5),`;

/** The blob's Site health fields: vitals, vitalsSite, vitalsRatings, vitalsDaily, slowPages. */
export const HEALTH_FIELDS = `  'vitals', (select json_build_object(
    'lcp', percentile_cont(0.75) within group (order by (properties->>'lcp')::numeric) filter (where properties ? 'lcp'),
    'fcp', percentile_cont(0.75) within group (order by (properties->>'fcp')::numeric) filter (where properties ? 'fcp'),
    'ttfb', percentile_cont(0.75) within group (order by (properties->>'ttfb')::numeric) filter (where properties ? 'ttfb'),
    'inp', percentile_cont(0.75) within group (order by (properties->>'inp')::numeric) filter (where ${INP_SPEC}),
    'cls', percentile_cont(0.75) within group (order by (properties->>'cls')::numeric) filter (where properties ? 'cls'),
    'nLcp', count(*) filter (where properties ? 'lcp'), 'nFcp', count(*) filter (where properties ? 'fcp'),
    'nTtfb', count(*) filter (where properties ? 'ttfb'), 'nInp', count(*) filter (where ${INP_SPEC}),
    'nCls', count(*) filter (where properties ? 'cls'),
    -- [removed when published: a note that named a real site or a private business detail]
    'nInpOld', count(*) filter (where properties ? 'inp' and not ${INP_SPEC}),
    'inpOldUntil', to_char(max(occurred_at) filter (where properties ? 'inp' and not ${INP_SPEC})
      at time zone ${REPORT_TZ}, 'YYYY-MM-DD')) from vit),
  -- The whole site, not only the six listed pages: measured loads, the poor
  -- ones, the visits measured and the pages that had a poor load.
  'vitalsSite', (select json_build_object('n', count(*), 'poor', count(*) filter (where ${VERY_SLOW}),
    'visits', count(distinct session_id),
    'pages', count(distinct path) filter (where ${VERY_SLOW} and path is not null)) from vit),
  'vitalsRatings', (select json_build_object(
    'lcp', json_build_object('good', count(*) filter (where (properties->>'lcp')::numeric <= 2500),
      'mid', count(*) filter (where (properties->>'lcp')::numeric > 2500 and (properties->>'lcp')::numeric <= 4000),
      'poor', count(*) filter (where (properties->>'lcp')::numeric > 4000)),
    'inp', json_build_object('good', count(*) filter (where ${INP_SPEC} and (properties->>'inp')::numeric <= 200),
      'mid', count(*) filter (where ${INP_SPEC} and (properties->>'inp')::numeric > 200 and (properties->>'inp')::numeric <= 500),
      'poor', count(*) filter (where ${INP_SPEC} and (properties->>'inp')::numeric > 500)),
    'cls', json_build_object('good', count(*) filter (where (properties->>'cls')::numeric <= 0.1),
      'mid', count(*) filter (where (properties->>'cls')::numeric > 0.1 and (properties->>'cls')::numeric <= 0.25),
      'poor', count(*) filter (where (properties->>'cls')::numeric > 0.25)),
    'fcp', json_build_object('good', count(*) filter (where (properties->>'fcp')::numeric <= 1800),
      'mid', count(*) filter (where (properties->>'fcp')::numeric > 1800 and (properties->>'fcp')::numeric <= 3000),
      'poor', count(*) filter (where (properties->>'fcp')::numeric > 3000)),
    'ttfb', json_build_object('good', count(*) filter (where (properties->>'ttfb')::numeric <= 800),
      'mid', count(*) filter (where (properties->>'ttfb')::numeric > 800 and (properties->>'ttfb')::numeric <= 1800),
      'poor', count(*) filter (where (properties->>'ttfb')::numeric > 1800))) from vit),
  'vitalsDaily', (select coalesce(json_agg(json_build_object('d', days.d, 'lcp', vd.lcp, 'inp', vd.inp,
      'cls', vd.cls, 'fcp', vd.fcp, 'ttfb', vd.ttfb,
      'n', coalesce(vd.n, json_build_object('lcp', 0, 'inp', 0, 'cls', 0, 'fcp', 0, 'ttfb', 0))) order by days.d), '[]'::json)
    from days left join vd using (d)),
  'slowPages', (select coalesce(json_agg(json_build_object('path', sp.path, 'n', sp.n, 'poor', sp.poor,
      'visits', sp.visits,
      'devices', (select jsonb_object_agg(k, c) from sdim where sdim.path = sp.path and dim = 'devices'),
      'countries', (select jsonb_object_agg(k, c) from sdim where sdim.path = sp.path and dim = 'countries'),
      'channels', (select jsonb_object_agg(k, c) from sdim where sdim.path = sp.path and dim = 'channels'),
      'overLine', (select j from sover where sover.path = sp.path),
      'recent', (select coalesce(json_agg(json_build_object(
          'd', to_char(r.occurred_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD'),
          'sessionId', r.session_id,
          'device', r.device_type, 'country', r.country, 'channel', r.channel_type,
          'city', r.properties->>'city',
          'slowestResourceMs', (r.properties->>'slowest_resource_ms')::numeric,
          'longTaskMs', (r.properties->>'long_task_ms')::numeric,
          'resourceBytes', (r.properties->>'resource_bytes')::numeric,
          'resourceCount', (r.properties->>'resource_count')::numeric,
          'lcp', (r.properties->>'lcp')::numeric, 'fcp', (r.properties->>'fcp')::numeric,
          'ttfb', (r.properties->>'ttfb')::numeric,
          'inp', case when r.properties ? 'inp_spec' then (r.properties->>'inp')::numeric end,
          'cls', (r.properties->>'cls')::numeric) order by r.rn), '[]'::json)
        from srecent r where r.path = sp.path))
      order by sp.poor desc, sp.path), '[]'::json) from sp),`;
