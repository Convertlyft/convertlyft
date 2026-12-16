import { LOST_PAGEVIEW } from './lost-views-sql.mjs';
import { REPORT_TZ } from './report-tz-sql.mjs';
// /paths: entries, exits, page-to-page moves and per-page stats. Split out of
// explore-sql.mjs (2026-10-05), which re-exports it. Plain .mjs, vendored to
// staging, imports only report-tz-sql.mjs.
//
// THE DATE WINDOW is a half-open range on the raw timestamps, not
// `(ts at time zone <zone>)::date between $2 and $3`. Same rows (local
// midnight is what `(date)::timestamp at time zone <zone>` resolves to; see the
// funnel's note in explore-sql.mjs for zones with daylight saving), but the
// cast form hid started_at from idx_sessions_ws_started, so the sessions read
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
// 5-minute clamp, live-sql.mjs) and skips older months.
//
// movesOut: every move leaving each From page in `transitions`, counted over
// ALL moves in the range. It is the denominator of "share of moves leaving
// this page"; the 25 rows shown are not, and dividing by them read 87% where
// [removed when published: a note that named a real site or a private business detail]
// view of the same page is not a move, here or in `transitions`.
// CVL-521: pcount also counts a lost-pageview visit's landing as one view of its entry page (lost-views-sql.mjs).
export const PATHS_SQL = `
with pv as (select session_id, path, occurred_at,
    lead(path) over (partition by session_id order by occurred_at, event_id) next_path
  from events_v2 where workspace_id = $1 and not is_internal and event_key = 'pageview'
    and occurred_at >= ($2::date)::timestamp at time zone ${REPORT_TZ}
    and occurred_at < ($3::date + 1)::timestamp at time zone ${REPORT_TZ}
    and received_at >= ($2::date)::timestamp at time zone ${REPORT_TZ} - interval '5 minutes'),
sess as materialized (select entry_path, exit_path, converted, engaged_ms, entry_device, had_pageview from sessions
  where workspace_id = $1 and not is_internal and is_visit and not likely_bot
    and started_at >= ($2::date)::timestamp at time zone ${REPORT_TZ}
    and started_at < ($3::date + 1)::timestamp at time zone ${REPORT_TZ}),
pstats as (select entry_path path, count(*)::int sessions, count(*) filter (where converted) converted,
    round(avg(engaged_ms))::int avg_engaged_ms,
    mode() within group (order by entry_device) top_device
  from sess where entry_path is not null group by 1),
pcount as (select path, count(*)::int pageviews from (select path from pv
    union all select entry_path from sess where ${LOST_PAGEVIEW}) z where path is not null group by 1),
moves as (select path, next_path, count(*)::int n from pv
  where next_path is not null and next_path <> path group by 1, 2),
-- Referenced twice, so materialized once: transitions and movesOut see the same 25.
top as (select * from moves order by n desc, path, next_path limit 25)
select json_build_object(
  'entries', (select coalesce(json_agg(json_build_object('path', entry_path, 'n', n) order by n desc, entry_path), '[]'::json)
    from (select entry_path, count(*) n from sess where entry_path is not null
      group by 1 order by 2 desc, 1 limit 10) x),
  'exits', (select coalesce(json_agg(json_build_object('path', exit_path, 'n', n) order by n desc, exit_path), '[]'::json)
    from (select exit_path, count(*) n from sess where exit_path is not null
      group by 1 order by 2 desc, 1 limit 10) x),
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
