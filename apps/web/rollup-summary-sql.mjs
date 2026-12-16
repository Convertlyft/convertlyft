// /summary and /live's event count from the rollups (ROLLUPS-DESIGN.md §3), read from the hourly tables and
// grouped into days in the site's report zone (K4: rollup-core-sql.mjs readDay, hoursOf).
// Same parameters as SUMMARY_SQL ($1 workspace, $2/$3 the caller, $4/$5 the window)
// plus, in the 'params' form, $6 = events_wm and $7 = sessions_through.
//
// THE BOUNDARY (§2.3): rollup_hour holds exactly the events received at or before W,
// so a figure is its rollup rows plus the same aggregate over `tail` — the events
// received after W that occurred in the window. Visits come from rollup_session_hour
// for the hours up to the end of sessions_through (a writer day: sthruHour) and from `sessions` after it (`so`). The window
// arithmetic, the roster, name, firstDay, purchase.mapped and today are SUMMARY_SQL's
// own, read raw.
import { CAME_BACK_DAILY, CAME_BACK_JOIN, CHANNEL_CODES, DEVICE_CODES, ENTRY_CHANNEL, NOT_CARRIED, NOT_SIGN_IN, STORED_CHANNEL, cameBackCte, deviceClass, jsonEach, sumEach } from './channel-sql.mjs';
import {
  channelOf, dayHour, dayStart, estimatedJson, hourDay, hoursOf, keysCte, keysOf, readDay, readDayStart, sketchCountAgg, sketchHash,
  sketchRows, stateCte, sthruHour,
} from './rollup-core-sql.mjs';
import { SUMMARY_PAGES_LIMIT, VISIT, firstDayOf, notLocalFile, rosterCtes } from './summary-sql.mjs';
import { REPORT_TZ, reportTz } from './report-tz-sql.mjs';
import { unstitchedJson } from './unstitched-orders-sql.mjs';

const VIS = sketchHash('visitor_id');
const count = sketchCountAgg('h', 'c');

export const summaryRollupSql = (form) => `with recursive ${stateCte(form, { w: '$6', sthru: '$7' })},
fd as (select (select ${readDay('created_at')} from workspaces where id = $1) d),
wf as (select least(greatest($4::date, coalesce(d, $4::date)), $5::date) f, $5::date t, d from fd),
ws as (select f, t, least(greatest(f - (t - f + 1), coalesce(d, f - (t - f + 1))), f) s from wf),
w as (select f, t, s,
    ${readDayStart('s')} s_at,
    ${readDayStart('f')} f_at,
    ${readDayStart('t + 1')} end_at
  from ws),
${keysCte('tk', '(select w from st)')},
tail as materialized (select event_key, visitor_id, path, occurred_at, country, session_id, stage_id, ${readDay('occurred_at')} d
  from events_v2 where workspace_id = $1 and not is_internal and event_key = any(${keysOf('tk')})
    and received_at > (select w from st)
    and occurred_at >= (select s_at from w) and occurred_at < (select end_at from w)),
-- The key rows for every day shown (s..t); the path rows for the window only (f..t): the ranking reads no earlier day,
-- [removed when published: a note that named a real site or a private business detail]
-- Home reads, and the period before was half of them.
r as materialized (select grain, ${hourDay('hour')} as day, k1, n from rollup_hour
  where workspace_id = $1 and grain = 'key'
    and ${hoursOf('(select s from w)', '(select t from w)')}
  union all select grain, ${hourDay('hour')}, k1, n from rollup_hour
  where workspace_id = $1 and grain = 'path'
    and ${hoursOf('(select f from w)', '(select t from w)')}),
-- Sketches only where a figure needs them: countries and orders here, the ten pages' below.
rc as materialized (select grain, ${hourDay('hour')} as day, k1, ids, ids_cut from rollup_hour
  where workspace_id = $1 and grain in ('country', 'stage')
    and ${hoursOf('(select f from w)', '(select t from w)')}),
days as (select generate_series((select s from w), (select t from w), interval '1 day')::date d),
${cameBackCte(readDay, VISIT, '(select s_at from w)', '(select end_at from w)')}-- rs: the channel rows and the columns read from them. The entry rows are read in re, for the listed pages only.
rs as materialized (select grain, ${hourDay('hour')} as day, sessions, conversions, entry_channel, ai_tag, device, ids, ids_cut
  from rollup_session_hour where workspace_id = $1 and grain = 'channel'
    and hour >= ${dayHour('(select s from w)')} and hour < least(${dayHour('(select t from w) + 1')}, ${sthruHour('(select sthru from st)')})),
so as materialized (select * from sessions where workspace_id = $1 and not is_internal and ${VISIT}
    and started_at >= greatest((select s_at from w), ${dayStart('(select sthru from st) + 1')})
    and started_at < (select end_at from w)),
${rosterCtes('$2', '$3')},
sd as (select d, sum(n) n, sum(conv) conv, sum(paid) paid, sum(dir) dir, sum(mob) mob, sum(desk) desk,
    ${sumEach('ch', CHANNEL_CODES, 'c_', 'n')}, ${sumEach('dv', DEVICE_CODES, 'v_', 'n')} from (
    select day d, sessions n, conversions conv, case when entry_channel = 'paid' then sessions else 0 end paid,
      case when entry_channel = 'direct' then sessions else 0 end dir,
      case when device = 'mobile' then sessions else 0 end mob, case when device = 'desktop' then sessions else 0 end desk,
      ${channelOf('rs.entry_channel', 'rs.ai_tag')} ch, ${deviceClass('device')} dv
    from rs where grain = 'channel'
    union all select ${readDay('started_at')}, 1, converted::int, (${STORED_CHANNEL} = 'paid')::int, (${STORED_CHANNEL} = 'direct')::int,
      (entry_device = 'mobile')::int, (entry_device = 'desktop')::int, ${ENTRY_CHANNEL}, ${deviceClass('entry_device')} from so) z group by d),
-- CVL-388 S10: From Google. The rollups keep the channel, not the engine (0322), so these few
-- visits are counted from sessions over the window, as cvl_kpi counts its visits (kpi-sql.mjs) — by the shared VISIT
-- [removed when published: a note that named a real site or a private business detail]
gg as (select ${readDay('started_at')} d, count(*) n from sessions where workspace_id = $1 and not is_internal and ${VISIT}
    and started_at >= (select s_at from w) and started_at < (select end_at from w)
    and entry_channel_detail = 'organic_search' and entry_platform = 'google'${NOT_SIGN_IN}${NOT_CARRIED} group by 1),
vd as (select d, ${count} vis, coalesce(bool_or(c), false) cut from (
    select rs.day d, h, rs.ids_cut c from ${sketchRows('rs')} where rs.grain = 'channel'
    union all select ${readDay('started_at')}, ${VIS}, false from so) z group by d),
ed as (select d, sum(n) n from (select day d, n from r where grain = 'key' union all select d, 1 from tail) z group by d),
tv as (select ${count} vis, coalesce(bool_or(c), false) cut from (
    select h, rs.ids_cut c from ${sketchRows('rs')} where rs.grain = 'channel' and rs.day >= (select f from w)
    union all select ${VIS}, false from so where started_at >= (select f_at from w)) z),
pg as (select path, sum(n) events from (
    select k1 path, n from r where grain = 'path' and day >= (select f from w) and k1 is not null
    union all select path, 1 from tail where occurred_at >= (select f_at from w) and path is not null
      and event_key <> 'bot_filtered') z group by path),
pages as (select path, events from pg where ${notLocalFile('path')} order by events desc, path limit ${SUMMARY_PAGES_LIMIT}),
pvis as (select z.path, ${count} visitors, coalesce(bool_or(c), false) cut from (
    select pr.k1 path, h, pr.ids_cut c from rollup_hour pr left join lateral unnest(pr.ids) h on true
    where pr.workspace_id = $1 and pr.grain = 'path' and ${hoursOf('(select f from w)', '(select t from w)', 'pr.hour')}
      -- an index condition: the window's path rows are walked once, not once per listed page.
      and pr.k1 = any(array(select path from pages))
    union all select path, ${VIS}, false from tail where occurred_at >= (select f_at from w)
      and path in (select path from pages) and event_key <> 'bot_filtered') z group by z.path),
evday as (select path, d, sum(n) n from (
    select k1 path, day d, n from r where grain = 'path' and k1 in (select path from pages)
    -- the period before the window (s up to f), the listed pages' rows only: the path is an index condition.
    union all select pb.k1, ${hourDay('pb.hour')}, pb.n from rollup_hour pb
    where pb.workspace_id = $1 and pb.grain = 'path' and pb.hour >= ${dayHour('(select s from w)')}
      and pb.hour < ${dayHour('(select f from w)')} and pb.k1 = any(array(select path from pages))
    union all select path, d, 1 from tail where path in (select path from pages) and event_key <> 'bot_filtered') z group by 1, 2),
spark as (select p.path, json_agg(coalesce(c.n, 0) order by d.d) sp
  from pages p cross join days d left join evday c on c.path = p.path and c.d = d.d
  group by 1),
-- The listed pages' entry rows only (eng is read for them alone): the path is an index condition, so the window's
-- [removed when published: a note that named a real site or a private business detail]
re as (select path, engaged_sum, engaged_cnt, sessions, conversions from rollup_session_hour
  where workspace_id = $1 and grain = 'entry' and path = any(array(select path from pages))
    and hour >= ${dayHour('(select s from w)')} and hour < least(${dayHour('(select t from w) + 1')}, ${sthruHour('(select sthru from st)')})
    and ${hourDay('hour')} >= (select f from w)),
eng as (select path entry_path, round((sum(esum)::numeric / sum(ecnt)::numeric) / 1000.0, 0) avg_s,
    sum(cnt) n_sess, sum(conv) conv from (
    select path, engaged_sum esum, engaged_cnt ecnt, sessions cnt, conversions conv
      from re
    union all select entry_path, engaged_ms, 1, 1, converted::int
      from so where started_at >= (select f_at from w) and entry_path is not null) z group by 1),
cn as (select k c, ${count} n, coalesce(bool_or(c), false) cut from (
    select rc.k1 k, h, rc.ids_cut c from ${sketchRows('rc')} where rc.grain = 'country'
    union all select coalesce(country, 'unknown'), ${VIS}, false from tail where occurred_at >= (select f_at from w)
      and event_key <> 'bot_filtered') z group by k),
pst as (select s.id from stages s join funnels f on f.id = s.funnel_id
  where f.workspace_id = $1 and f.kind = 'stage_model' and s.key = 'purchase'
  order by s.position asc, s.id limit 1),
-- CVL-388 unstitched orders: no visit, so no sketch holds them; read raw (a handful of rows, unstitched-orders-sql.mjs).
-- A top-level scan bounded on received_at (the partition key) from a day before the window, so late beacons count
-- and the months before it are pruned at run time (events-partition-pruning.test.ts).
un as materialized (select e.id, e.properties->>'order_id' order_id, e.path from events_v2 e
  where e.workspace_id = $1 and not e.is_internal and e.stage_id = (select id from pst) and e.session_id is null
    and e.received_at >= (select f_at - interval '1 day' from w)
    and e.occurred_at >= (select f_at from w) and e.occurred_at < (select end_at from w)),
ord as (select ${count} n, coalesce(bool_or(c), false) cut from (
    select h, rc.ids_cut c from ${sketchRows('rc')} where rc.grain = 'stage'
      and rc.k1 = (select id::text from pst)
    union all select ${sketchHash('session_id')}, false from tail where occurred_at >= (select f_at from w)
      and stage_id = (select id from pst) and session_id is not null) z)
select json_build_object(
  'name', (select name from workspaces where id = $1),
  'firstDay', (select d from fd)::text,
  'window', (select json_build_object('from', f::text, 'to', t::text) from w),
  'dataStart', (select s from w)::text,
  'daily', (select json_agg(json_build_object('d', days.d,
      'sessions', coalesce(sd.n, 0), 'visitors', coalesce(vd.vis, 0), 'conversions', coalesce(sd.conv, 0),
      'paid', coalesce(sd.paid, 0), 'direct', coalesce(sd.dir, 0),
      'mobile', coalesce(sd.mob, 0), 'desktop', coalesce(sd.desk, 0),
      'channels', ${jsonEach('sd', CHANNEL_CODES, 'c_')}, 'devices', ${jsonEach('sd', DEVICE_CODES, 'v_')},
      ${CAME_BACK_DAILY}'google', coalesce(gg.n, 0),
      'events', coalesce(ed.n, 0)) order by days.d)
    from days left join sd using (d) left join vd using (d) left join ed using (d) left join gg using (d)${CAME_BACK_JOIN}),
  'totals', json_build_object(
    'visitors', (select vis from tv),
    'sessions', (select coalesce(sum(n), 0) from sd where d >= (select f from w)),
    'conversions', (select coalesce(sum(conv), 0) from sd where d >= (select f from w)),
    'events', (select coalesce(sum(n), 0) from ed where d >= (select f from w))),
  'pages', (select coalesce(json_agg(json_build_object('path', p.path, 'events', p.events,
      'visitors', v.visitors, 'avgSeconds', e.avg_s, 'sessions', coalesce(e.n_sess, 0),
      'conversions', coalesce(e.conv, 0), 'daily', s.sp) order by p.events desc, p.path), '[]'::json)
    from pages p left join pvis v on v.path = p.path left join eng e on e.entry_path = p.path left join spark s on s.path = p.path),
  'countries', (select coalesce(json_agg(json_build_object('label', c, 'value', n) order by n desc, c), '[]'::json) from cn),
  'countrySightings', (select coalesce(sum(n), 0) from cn),
  'purchase', json_build_object('mapped', exists (select 1 from pst),
    -- S14 (CVL-388): the last day an order was recorded at all (UTC), so Home says "set up; the last order was on Oct 5"
    -- instead of claiming tracking is on. CVL-921 S10: read by the stamp ingest put on the event (rollup_daily_stage_visitors,
    -- a row for any day an event landed on the step, a Shopify pixel order with no visit too), not by the keys mapped now:
    -- a key the owner counts today must not turn the days it fired before into results (forward-only, owner Q-S10 A).
    'lastOrderDay', case when exists (select 1 from pst) then (select to_char(max(r.day), 'YYYY-MM-DD')
      from rollup_daily_stage_visitors r where r.workspace_id = $1 and r.stage_id = (select id from pst)) end,
    'orders', case when exists (select 1 from pst) then (select n from ord) end,
    'unstitched', case when exists (select 1 from pst) then ${unstitchedJson('un')} end),
  'today', to_char(now() at time zone ${REPORT_TZ}, 'YYYY-MM-DD'),
  'workspaces', (select coalesce(json_agg(json_build_object('id', r.id, 'name', r.name,
      'sessions', coalesce(c.sessions, 0),
      'lastSeen', to_char(c.last_at at time zone ${reportTz('r.id')}, 'YYYY-MM-DD HH24:MI'),
      'firstDay', ${firstDayOf('r.created_at', 'r.id')}, 'reportZone', ${reportTz('r.id')}, 'siteUrl', r.site_url,
      -- The caller's seat, as WORKSPACES_SQL reads it (CVL-388 S7).
      'role', case when $3::boolean then 'owner' else m.role end,
      'rights', case when $3::boolean then '{}'::text[] else coalesce(m.rights, '{}') end) order by coalesce(c.sessions, 0) desc, r.name, r.id), '[]'::json)
    from roster r left join counts c on c.workspace_id = r.id
    left join workspace_members m on not $3::boolean and m.workspace_id = r.id and m.user_id = $2 and m.removed_at is null),
  'at', to_char(now() at time zone ${REPORT_TZ}, 'HH24:MI:SS'),
  'estimated', ${estimatedJson([
    ['totals.visitors', '(select cut from tv)'], ['daily.visitors', '(select bool_or(cut) from vd)'],
    ['pages.visitors', '(select bool_or(cut) from pvis)'], ['countries', '(select bool_or(cut) from cn)'],
    ['purchase.orders', '(select cut from ord)']])}
) blob`;

/** /summary from the rollups, PR 2's form: $6 = events_wm, $7 = sessions_through. */
export const SUMMARY_ROLLUP_SQL = summaryRollupSql('params');

/** LIVE_SQL's `events` from the rollups: $1 workspace, $2 = events_wm. */
export const liveEventsRollupSql = (form) => `with recursive ${stateCte(form, { w: '$2' })},
${keysCte('tk', '(select w from st)')}
select ((select coalesce(sum(n), 0) from rollup_hour where workspace_id = $1 and grain = 'key'
      and hour >= ${dayHour(readDay('now()'))})
  + (select count(*) from events_v2 where workspace_id = $1 and not is_internal and event_key = any(${keysOf('tk')})
      and received_at > (select w from st)
      and occurred_at >= date_trunc('day', now() at time zone ${REPORT_TZ}) at time zone ${REPORT_TZ}))::int as events`;
export const LIVE_EVENTS_ROLLUP_SQL = liveEventsRollupSql('params');
