import { REPORT_TZ } from './report-tz-sql.mjs';
import { LOST_PAGEVIEW } from './lost-views-sql.mjs';
// GET /page-flow: the Paths page's one read (app audit 2026-09-30, 04-understand/paths).
// Plain .mjs, vendored to staging, imports only report-tz-sql.mjs.
//
// ONE PASS OVER THE PAGE-VIEW STREAM. /paths counts entries and exits from the
// sessions table (any event) and views from page views, so a page could end more
// [removed when published: a note that named a real site or a private business detail]
// 15 views, 19 exits). Here every per-page figure comes from the same page views:
//   views = went_on + again + left_site, on every page.
//   went_on   the visit's next page view is another page (a move; the movesOut of /paths)
//   again     the visit's next page view is this same page (a reload, or one view sent twice)
//   left_site this was the visit's last page view
//   started / only_page / started_converted   visits whose FIRST page view is this page;
//             only_page = every page view of the visit is this page; converted = sessions.converted
//   next / prev   the top 5 moves out of / into the page (path <> next path, both known)
// A visit is a session id with at least one page view in the window. Page views with
// no session id cannot belong to a visit and are counted only in the totals.
//
// [removed when published: a note that named a real site or a private business detail]
// is not a date cast), with the same received_at lower bound. The sessions read is
// bounded by started_at, through idx_sessions_ws_started. Pages are capped at 200 by
// views; the totals count every page. The span is capped at PAGE_FLOW_MAX_DAYS
// (pageFlowSpan) until the daily rollups carry this read.
//
// CVL-521: a visit whose page view was lost (lost-views-sql.mjs) landed on its entry page and left: one view of it
// (left_site), a visit started there on its only page, as Traffic › Pages counts it — so it is no longer in
// sessions_in_range_without_pageview. A visit that also sent a page view in the window is counted from that view.
//
// $1 workspace, $2 from, $3 to (days in the site's report zone, K2, inclusive).
const PV_WINDOW = `occurred_at >= ($2::date)::timestamp at time zone ${REPORT_TZ}
    and occurred_at < ($3::date + 1)::timestamp at time zone ${REPORT_TZ}
    and received_at >= ($2::date)::timestamp at time zone ${REPORT_TZ} - interval '5 minutes'`;

export const PAGE_FLOW_SQL = `
with raw as materialized (select session_id, path, occurred_at, event_id from events_v2
  where workspace_id = $1 and not is_internal and event_key = 'pageview'
    and ${PV_WINDOW}),
pv as materialized (select session_id, path,
    lead(path) over w next_path, lead(true, 1, false) over w has_next, row_number() over w rn
  from raw where session_id is not null
  window w as (partition by session_id order by occurred_at, event_id)),
vis as materialized (select session_id, max(path) filter (where rn = 1) first_path,
    count(distinct coalesce(path, '')) = 1 only_page
  from pv group by 1),
-- One sessions_pkey probe per visit: a join here read every session the site ever had.
vconv as materialized (select v.*, coalesce((select s.converted from sessions s
    where s.workspace_id = $1 and s.session_id = v.session_id), false) converted from vis v),
-- Visits the sessions table started in the window; materialized, so the range is read through idx_sessions_ws_started
-- on its own.
sin as materialized (select session_id, converted, entry_path, exit_path, had_pageview from sessions
  where workspace_id = $1 and not is_internal and is_visit and not likely_bot
    and started_at >= ($2::date)::timestamp at time zone ${REPORT_TZ}
    and started_at < ($3::date + 1)::timestamp at time zone ${REPORT_TZ}),
lost as materialized (select s.session_id, s.entry_path path, s.converted from sin s
  where ${LOST_PAGEVIEW} and s.entry_path is not null and not exists (select 1 from vis v where v.session_id = s.session_id)),
page as materialized (select path, count(*)::int views, sum(went_on)::int went_on, sum(again)::int again,
    sum(left_site)::int left_site
  from (select path, (has_next and next_path is distinct from path)::int went_on,
      (has_next and next_path is not distinct from path)::int again, (not has_next)::int left_site from pv
    union all select path, 0, 0, 1 from lost) z where path is not null group by 1),
starts as (select first_path path, count(*)::int started, (count(*) filter (where only_page))::int only_page,
    (count(*) filter (where converted))::int started_converted
  from (select first_path, only_page, converted from vconv union all select path, true, converted from lost) z
  where first_path is not null group by 1),
flow as materialized (select p.*, coalesce(s.started, 0) started, coalesce(s.only_page, 0) only_page,
    coalesce(s.started_converted, 0) started_converted
  from page p left join starts s on s.path = p.path),
top as materialized (select * from flow order by views desc, path limit 200),
pairs as materialized (select path, next_path, count(*)::int n from pv
  where path is not null and next_path is not null and next_path <> path group by 1, 2),
nx as (select path, json_agg(json_build_object('path', next_path, 'n', n) order by n desc, next_path) j
  from (select q.*, row_number() over (partition by q.path order by q.n desc, q.next_path) k
    from pairs q where q.path in (select path from top)) z where k <= 5 group by 1),
pr as (select next_path path, json_agg(json_build_object('path', path, 'n', n) order by n desc, path) j
  from (select q.*, row_number() over (partition by q.next_path order by q.n desc, q.path) k
    from pairs q where q.next_path in (select path from top)) z where k <= 5 group by 1),
-- Visits the sessions table started in the window that sent no page view in it and are not a lost-pageview landing:
-- a Shopify checkout sends none, so a sale can sit here and nowhere on the page.
nopv as (select count(*)::int n, (count(*) filter (where s.converted))::int conv,
    (count(*) filter (where s.converted and (s.entry_path like '/checkouts/%' or s.exit_path like '/checkouts/%')))::int conv_checkout
  from sin s where not exists (select 1 from vis v where v.session_id = s.session_id)
    and not exists (select 1 from lost l where l.session_id = s.session_id))
select json_build_object(
  'totals', json_build_object(
    'pageviews', (select count(*)::int from pv) + (select count(*)::int from lost),
    'visits', (select count(*)::int from vis) + (select count(*)::int from lost),
    'visits_converted', (select count(*)::int from vconv where converted) + (select count(*)::int from lost where converted),
    'pages', (select count(*)::int from flow),
    'pages_ended', (select count(*)::int from flow where left_site > 0),
    'pages_started', (select count(*)::int from flow where started > 0),
    'pageviews_without_visit', (select count(*)::int from raw where session_id is null),
    'sessions_in_range_without_pageview', (select n from nopv),
    'sessions_in_range_converted_without_pageview', (select conv from nopv),
    'sessions_in_range_converted_without_pageview_checkout', (select conv_checkout from nopv)),
  'pages', (select coalesce(json_agg(json_build_object('path', t.path, 'views', t.views, 'went_on', t.went_on,
      'again', t.again, 'left_site', t.left_site, 'started', t.started, 'only_page', t.only_page,
      'started_converted', t.started_converted,
      'next', coalesce(nx.j, '[]'::json), 'prev', coalesce(pr.j, '[]'::json)) order by t.views desc, t.path), '[]'::json)
    from top t left join nx on nx.path = t.path left join pr on pr.path = t.path)
) blob`;

// The raw read sorts every page view in the window; a year is the most it is asked for.
export const PAGE_FLOW_MAX_DAYS = 366;

/** [from, to] when the window is 1..PAGE_FLOW_MAX_DAYS days; throws otherwise (the route's 400). */
export function pageFlowSpan(from, to) {
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
  if (!(days >= 1 && days <= PAGE_FLOW_MAX_DAYS)) throw new Error('page-flow window');
  return [from, to];
}
