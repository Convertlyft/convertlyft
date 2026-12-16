// /paths and /heatmap-pages from the rollups (ROLLUPS-DESIGN.md §3): the hourly tables, grouped into the
// site's report days (K4).
//
// PATHS: same parameters as PATHS_SQL ($1 workspace, $2/$3 the report days) plus, in
// the 'params' form, $4 = events_wm and $5 = sessions_through. A move is stored on
// its FROM view's hour with `span` hours to its TO view, so keeping the FROM day in
// [f, t] and the TO day (hour + span) <= t is PATHS_SQL's in-window lead(); the tail adds the change its
// pageviews make to their sessions' moves (moveDeltaCtes, hi = infinity).
//
// HEATMAP PICKER: same parameters as HEATMAP_META_SQL ($1, nullable $2/$3) plus, in
// the 'params' form, $4 = heatmap_wm. `heatmap` rows count an hour of
// occurred_at, `heatmap_all` every point; the tail is the points received since.
import { lostViews } from './lost-views-sql.mjs';
import { READ_DAY_BUCKET, dayHour, dayStart, hourDay, hoursOf, moveDeltaCtes, readDay, readDayStart, stateCte, sthruHour } from './rollup-core-sql.mjs';

export const pathsRollupSql = (form) => `with ${stateCte(form, { w: '$4', sthru: '$5' })},
b as (select ${readDayStart('$2::date')} f_at, ${readDayStart('$3::date + 1')} end_at),
r as materialized (select grain, ${hourDay('hour')} as day, k1, k2,
    case when grain = 'move' then (${hourDay("hour + k3::int * interval '1 hour'")} - ${hourDay('hour')})::text else k3 end k3, n, m
  from rollup_hour where workspace_id = $1 and grain in ('move', 'path') and ${hoursOf('$2::date', '$3::date')}),
pvt as (select path, occurred_at from events_v2 where workspace_id = $1 and not is_internal and event_key = 'pageview'
    and received_at > (select w from st) and occurred_at >= (select f_at from b) and occurred_at < (select end_at from b)),
rs as materialized (select *, ${hourDay('hour')} as day from rollup_session_hour where workspace_id = $1 and grain in ('entry', 'exit')
    and hour >= ${dayHour('$2::date')} and hour < least(${dayHour('$3::date + 1')}, ${sthruHour('(select sthru from st)')})),
sess as materialized (select entry_path, exit_path, converted, engaged_ms, entry_device from sessions
  where workspace_id = $1 and not is_internal and is_visit and not likely_bot
    and started_at >= greatest((select f_at from b), ${dayStart('(select sthru from st) + 1')})
    and started_at < (select end_at from b)),
${moveDeltaCtes('mx', '(select w from st)', `'infinity'::timestamptz`, READ_DAY_BUCKET)},
moves as (select path, next_path, sum(n)::int n from (
    select k1 path, k2 next_path, n from r where grain = 'move' and day + k3::int <= $3::date
    union all select path, nxt, n from mx where d between $2::date and $3::date and d + span <= $3::date) z
  group by 1, 2 having sum(n) > 0),
top as (select * from moves order by n desc, path, next_path limit 25),
pcount as (select path, sum(m)::int pageviews from (select k1 path, m from r where grain = 'path'
    union all select path, 1 from pvt
    union all ${lostViews('(select f_at from b)', '(select end_at from b)')}) z where path is not null group by 1 having sum(m) > 0),
ent as (select path, device, sum(sessions) sessions, sum(conv) conv, sum(esum) esum, sum(ecnt) ecnt from (
    select path, device, sessions, conversions conv, engaged_sum esum, engaged_cnt ecnt from rs where grain = 'entry'
    union all select entry_path, entry_device, 1, converted::int, engaged_ms, 1 from sess) z group by 1, 2),
-- QA-101 (Pane 5): each path's most-visited entry device, chosen once for every path. As a correlated subquery
-- [removed when published: a note that named a real site or a private business detail]
td as (select distinct on (path) path, device from (select path, device, sum(sessions) n from ent
    where device is not null group by 1, 2) d order by path, n desc, device),
pstats as (select e.path, sum(e.sessions)::int sessions, sum(e.conv) converted,
    round(sum(e.esum)::numeric / sum(e.ecnt)::numeric)::int avg_engaged_ms, min(td.device) top_device
  from ent e left join td on td.path = e.path where e.path is not null group by 1),
ex as (select path, sum(sessions) n from (select path, sessions from rs where grain = 'exit'
    union all select exit_path, 1 from sess) z where path is not null group by 1)
select json_build_object(
  'entries', (select coalesce(json_agg(json_build_object('path', path, 'n', n) order by n desc, path), '[]'::json)
    from (select path, sum(sessions) n from ent where path is not null group by 1 order by 2 desc, 1 limit 10) x),
  'exits', (select coalesce(json_agg(json_build_object('path', path, 'n', n) order by n desc, path), '[]'::json)
    from (select path, n from ex order by 2 desc, 1 limit 10) x),
  'transitions', (select coalesce(json_agg(json_build_object('from', path, 'to', next_path, 'n', n) order by n desc, path, next_path), '[]'::json)
    from top),
  'movesOut', (select coalesce(json_object_agg(path, n order by path), '{}'::json)
    from (select path, sum(n)::int n from moves where path in (select path from top) group by 1) o),
  'pageStats', (select coalesce(json_agg(json_build_object('path', pc.path, 'pageviews', pc.pageviews,
      'sessions', coalesce(ps.sessions, 0), 'converted', coalesce(ps.converted, 0),
      'avgEngagedMs', ps.avg_engaged_ms, 'topDevice', ps.top_device) order by pc.pageviews desc, pc.path), '[]'::json)
    from (select * from pcount order by pageviews desc, path limit 25) pc
    left join pstats ps on ps.path = pc.path)
) blob`;

/** /paths from the rollups, PR 2's form: $4 = events_wm, $5 = sessions_through. */
export const PATHS_ROLLUP_SQL = pathsRollupSql('params');

export const heatmapMetaRollupSql = (form) => `with ${stateCte(form, { hw: '$4' })},
ht as (select path, device, ${readDay('occurred_at')} d from heatmap_points
  where workspace_id = $1 and received_at > (select hw from st)),
hp as (select path, device, sum(n) n, sum(n_all) n_all from (
    select k1 path, k2 device, n, 0 n_all from rollup_hour where workspace_id = $1 and grain = 'heatmap'
      and $2::date is not null and ${hoursOf('$2::date', '$3::date')}
    union all select k1, k2, case when $2::date is null then n else 0 end, n from rollup_hour
      where workspace_id = $1 and grain = 'heatmap_all'
    union all select path, device, case when $2::date is null or d between $2::date and $3::date then 1 else 0 end, 1 from ht) z
  group by 1, 2),
  busiest as (select path from hp group by path
    order by sum(n) desc, sum(n_all) desc, path limit 60)
select json_build_object(
  'pages', (select coalesce(json_agg(json_build_object(
      'path', hp.path, 'device', hp.device, 'n', hp.n, 'nAll', hp.n_all)
      order by hp.n desc, hp.n_all desc, hp.path, hp.device), '[]'::json)
    from hp join busiest using (path))
) blob`;

/** /heatmap-pages from the rollups, PR 2's form: $4 = heatmap_wm. */
export const HEATMAP_META_ROLLUP_SQL = heatmapMetaRollupSql('params');

