// /summary and the tenant roster: what Home reads, and who it may read it for.
// Split out of live-sql.mjs (2026-10-04), which re-exports everything here, so
// every existing import keeps working. Plain .mjs loaded by raw node and vendored
// to staging (the staging web bundle, scripts/staging-bundle.mjs), so it imports only
// channel-sql.mjs, which is vendored beside it.
//
// SUMMARY_SQL takes $1 = workspace, $2/$3 = the CALLER (user id, is-owner) — it
// embeds the tenant roster, filtered per caller the same way WORKSPACES_SQL is —
// and $4/$5 = the window it reads (summaryWindow, below).

import { CAME_BACK_DAILY, CAME_BACK_JOIN, CHANNEL_CODES, DEVICE_CODES, ENTRY_CHANNEL, NOT_CARRIED, NOT_SIGN_IN, STORED_CHANNEL, cameBackCte, deviceClass, jsonEach, sumEach } from './channel-sql.mjs';
import { REPORT_TZ, reportTz } from './report-tz-sql.mjs';
import { unstitchedJson } from './unstitched-orders-sql.mjs';

// How many pages the summary payload carries. The cap is real and it stays:
// `spark` below cross-joins these pages with every day since the workspace's
// floor, so an uncapped list grows as pages x days — a catalogue site would
// push that product through an endpoint the browser polls. What changed is
// what the screen is allowed to say about it: the Home heading used to read
// "Every page, ranked" over a list that stops here. See
// apps/web/src/dashboard/components/MainGrid.jsx.
export const SUMMARY_PAGES_LIMIT = 10;
/**
 * CVL-763 follow-up (UX review 3 Nov): a local file is no page of the site. The owner's preview opened from disk was
 * stored with its Windows file path as the page (drive letter, then the user's home folder) before #2114 stopped
 * counting file: pages, and Home listed it. The page lists (Home's, raw and rollup, and Traffic › Pages) leave out a
 * path that starts with a drive letter or holds /Users/ or file:.
 */
export const notLocalFile = (col) => `${col} !~ '^/?[A-Za-z]:/' and strpos(${col}, '/Users/') = 0 and strpos(${col}, 'file:') = 0`;

// [removed when published: a note that named a real site or a private business detail]
// event demo workspace before and after (EXPLAIN ANALYZE, prod, 2026-08-27):
// 1,241ms -> 814ms, byte-identical payload apart from the `at` clock field.
//
//  (a) `ev` NAMES ITS COLUMNS. Only five are read below — `id` (spark's
//      count), `path`, `visitor_id`, `occurred_at`, `country`. `select *`
//      dragged `properties`, the jsonb long tail of every event, into a
//      tuplestore this query then scans five times, and at work_mem 3.5MB it
//      spilled: "Sort Method: external merge  Disk: 3040kB". Adding a column
//      to this list is free; adding `select *` back is not.
//
//  (b) `evday` counts per (path, day) BEFORE the cross join. The cross join
//      itself has to stay — it is what emits a 0 for a day with no events,
//      and without it a quiet day would vanish from the sparkline instead of
//      reading zero. What changed is what it joins to: the old form
// [removed when published: a note that named a real site or a private business detail]
//      rows on (path, day) to do it (397ms of the 1,241). The numbers are the
//      same by construction — `count(ev.id)` over the matching rows is
//      `count(*)` of them, and no match is `coalesce(..., 0)`.
//
// THE WINDOW (2026-10-04). This used to read the workspace's WHOLE history on
// every Home load, so its cost grew with the account's age, not with what is on
// screen, and it opened every monthly partition events_v2 holds. It now reads
// one window, $4..$5 (report-zone days, from summaryWindow below): the range the
// person picked on Home, or the last SUMMARY_DEFAULT_DAYS when they picked none.
//
// WHAT EACH PART COVERS, because the screen has to be able to say it:
//   window ($4..$5)    totals, pages, countries — what the range label names.
//                      Pages and countries leave bot reports out (fix batch
//                      2026-10-10), as Visits always has: a bot report has no
//                      session, and Home read "Visits 0" over tables of bots.
//   the period before  the same length again, read only into `daily`, because
//                      that is what the compare chip divides by.
//   firstDay           the day the site was added (workspaces.created_at, in
// [removed when published: a note that named a real site or a private business detail]
//                      arrive before the site exists, and on prod none occurred
//                      before it either (0 rows, 2026-10-04). It is what "Since"
//                      reads from — one row by primary key, not a scan of history.
//   dataStart          the first day of `daily`: the period before, or firstDay
//                      if that is later. `daily` ends where the window ends.
//   window (echoed)    what was actually read — clamped to firstDay — so the
//                      label can never name a day the numbers do not cover.
//
// The received_at bound is written from $4/$5 alone, so the planner can prune
// with it; it is the earliest the period before can start, and firstDay only
// ever moves that later. No upper bound: events arrive late (no clamp that way).
export const SUMMARY_DEFAULT_DAYS = 60;
// A year and a day: wide enough for a year-on-year question, and no wider than
// what events_v2 keeps (pg_partman retention, 12 months).
export const SUMMARY_MAX_DAYS = 366;

const DAY_MS = 86_400_000;
const isoAddDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
// A real calendar date in YYYY-MM-DD, not just the shape of one: 2026-02-31 is refused.
const isRealDate = (s) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
};

/**
 * /summary's boundary: ?from/?to → the two report-zone dates SUMMARY_SQL reads as $4/$5 (`tz` is the site's
 * [removed when published: a note that named a real site or a private business detail]
 * Throws on anything that is not a range; the route answers 400.
 *   neither           the last SUMMARY_DEFAULT_DAYS days, ending today
 *   from alone        that one day, as on every other route (dateWindow in server.mjs)
 *   to alone          refused — a range needs its start
 *   not a real date   refused
 *   from after to     refused (a start in the future lands here once `to` stops at today)
 *   to after today    read up to today
 *   wider than SUMMARY_MAX_DAYS   the start moves up; the end is kept
 */
export function summaryWindow(rawFrom, rawTo, now = Date.now(), tz = 'Asia/Dubai') {
  // K2: today in the site's report zone (0323); en-CA formats a date as YYYY-MM-DD.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  if (rawFrom == null && rawTo == null) return [isoAddDays(today, -(SUMMARY_DEFAULT_DAYS - 1)), today];
  if (rawFrom == null) throw new Error('a range needs its start');
  const asked = rawTo ?? rawFrom;
  if (!isRealDate(rawFrom) || !isRealDate(asked)) throw new Error('not a date');
  if (rawFrom > asked) throw new Error('reversed range');
  const to = asked > today ? today : asked;
  if (rawFrom > to) throw new Error('starts in the future');
  const floor = isoAddDays(to, -(SUMMARY_MAX_DAYS - 1));
  return [rawFrom < floor ? floor : rawFrom, to];
}

/**
 * CVL-388 S10 (journey J1): Traffic's window (/analytics), clamped exactly as /summary clamps Home's — the end at
 * today, at most SUMMARY_MAX_DAYS, and the start at the day the site was added (SUMMARY_SQL's `wf`) — so a Home tile
 * and its room count the same days. `created` is that day in the report zone, or null when unknown.
 */
export function trafficWindow([rawFrom, rawTo], tz, created, now = Date.now()) {
  const [from, to] = summaryWindow(rawFrom, rawTo, now, tz);
  if (!created) return [from, to];
  const start = from < created ? created : from;
  return [start > to ? to : start, to];
}

// The tenant roster, as CTEs `roster` (the caller's workspaces, with the day
// each was added) and `counts` (their visit totals). Shared by WORKSPACES_SQL
// and SUMMARY_SQL so the two predicates cannot drift.
//
// THE COUNT IS STORED, NOT COUNTED (fix batch m3-4 PR10). The switcher prints
// "N sessions" with no period, so N is all-time — and it used to be count(*)
// over every non-internal session the site ever had, on every roster load, a
// read that grows with every visit. Migration 0210 keeps the same number in
// workspace_stats (triggers on `sessions`), so this is one row per workspace by
// primary key. last_at is the newest counted visit's start; it orders the
// switcher and nothing prints it. A workspace with no row has had no visit: 0.
export const rosterCtes = (user, owner) => `roster as (select w.id, w.name, w.created_at, nullif(trim(w.site_url), '') site_url from workspaces w
  where ${owner}::boolean
     -- A removed seat is no seat (TEAM-INVITES Q5, 0154) — in the switcher as
     -- everywhere else.
     or exists (select 1 from workspace_members m
                 where m.workspace_id = w.id and m.user_id = ${user} and m.removed_at is null)),
counts as (select st.workspace_id, st.sessions_total sessions, st.last_seen_at last_at
  from workspace_stats st join roster r on r.id = st.workspace_id)`;

// [removed when published: a note that named a real site or a private business detail]
// (apps/web/src/dashboard/internals/frame.js). Same expression as SUMMARY_SQL's
// `fd`, so the roster and Home can never name two different first days.
/** The day the site was added, in a report zone: $1's (REPORT_TZ) or, for a roster row, that workspace's own. */
export const firstDayOf = (createdAt, ws = null) => `((${createdAt}) at time zone ${ws ? reportTz(ws) : REPORT_TZ})::date::text`;

/**
 * CVL-388 QA-040: what makes a session a VISIT, everywhere a visit is counted — Home here, its rollup tail
 * (rollup-summary-sql.mjs) and cvl_kpi (kpi-sql.mjs). A likely bot (S5, bot-signals.ts) is not one. One
 * predicate so the counts cannot drift apart again. Billing counts the same visits, not the team's own either (owner
 * 2026-10-31, CVL-590: usage-counters.ts USAGE_CTES), plus one per session over its overflow line.
 */
export const VISIT = 'is_visit and not likely_bot';

export const SUMMARY_SQL = `
with fd as (select (select (created_at at time zone ${REPORT_TZ})::date from workspaces where id = $1) d),
wf as (select least(greatest($4::date, coalesce(d, $4::date)), $5::date) f, $5::date t, d from fd),
ws as (select f, t, least(greatest(f - (t - f + 1), coalesce(d, f - (t - f + 1))), f) s from wf),
w as (select f, t, s,
    s::timestamp at time zone ${REPORT_TZ} s_at,
    f::timestamp at time zone ${REPORT_TZ} f_at,
    (t + 1)::timestamp at time zone ${REPORT_TZ} end_at
  from ws),
evr as (select id, event_key, visitor_id, path, occurred_at, country, session_id, stage_id, properties->>'order_id' order_id from events_v2
    where workspace_id = $1 and not is_internal
      and received_at >= (($4::date - ($5::date - $4::date + 1))::timestamp at time zone ${REPORT_TZ})
        - interval '5 minutes'
      and occurred_at >= (select s_at from w) and occurred_at < (select end_at from w)),
ev as not materialized (select * from evr where occurred_at >= (select f_at from w)),
days as (select generate_series((select s from w), (select t from w), interval '1 day')::date d),
${cameBackCte((ts) => `(${ts} at time zone ${REPORT_TZ})::date`, VISIT, '(select s_at from w)', '(select end_at from w)')}sess_all as (select * from sessions where workspace_id = $1 and not is_internal and ${VISIT}
    and started_at >= (select s_at from w) and started_at < (select end_at from w)),
sess as not materialized (select * from sess_all where started_at >= (select f_at from w)),
${rosterCtes('$2', '$3')},
sd as (select (started_at at time zone ${REPORT_TZ})::date d, count(*) n, count(distinct visitor_id) vis,
    count(*) filter (where converted) conv,
    count(*) filter (where ${STORED_CHANNEL} = 'paid') paid,
    count(*) filter (where ${STORED_CHANNEL} = 'direct') dir,
    count(*) filter (where entry_device = 'mobile') mob,
    count(*) filter (where entry_device = 'desktop') desk,
    -- Home's tiles (2026-10-13): every channel by the channel table's expression, and
    -- phones / desktop / not recorded. paid/direct/mobile/desktop above stay for a page
    -- still open on the code before this.
    ${sumEach('ch', CHANNEL_CODES, 'c_')}, ${sumEach('dv', DEVICE_CODES, 'v_')},
    -- CVL-388 S10: Home's From Google (organic search whose engine was Google; 0370's labels).
    count(*) filter (where entry_channel_detail = 'organic_search' and entry_platform = 'google'${NOT_SIGN_IN}${NOT_CARRIED}) ggl
  from (select *, ${ENTRY_CHANNEL} ch, ${deviceClass('entry_device')} dv from sess_all) sa group by 1),
ed as (select (occurred_at at time zone ${REPORT_TZ})::date d, count(*) n from evr group by 1),
pages as (select path, count(*) events, count(distinct visitor_id) visitors
  from ev where path is not null and event_key <> 'bot_filtered' and ${notLocalFile('path')}
  group by 1 order by count(*) desc, path limit ${SUMMARY_PAGES_LIMIT}),
evday as (select path, (occurred_at at time zone ${REPORT_TZ})::date d, count(*) n
  from evr where path is not null and event_key <> 'bot_filtered' group by 1, 2),
spark as (select p.path, json_agg(coalesce(c.n, 0) order by d.d) sp
  from pages p cross join days d left join evday c on c.path = p.path and c.d = d.d
  group by 1),
eng as (select entry_path, round(avg(engaged_ms) / 1000.0, 0) avg_s, count(*) n_sess,
    count(*) filter (where converted) conv
  from sess where entry_path is not null group by 1),
cn as (select coalesce(country, 'unknown') c, count(distinct visitor_id) n from ev where event_key <> 'bot_filtered' group by 1),
pst as (select s.id from stages s join funnels f on f.id = s.funnel_id
  where f.workspace_id = $1 and f.kind = 'stage_model' and s.key = 'purchase'
  order by s.position asc, s.id limit 1)
select json_build_object(
  'name', (select name from workspaces where id = $1),
  'firstDay', (select d from fd)::text,
  'window', (select json_build_object('from', f::text, 'to', t::text) from w),
  'dataStart', (select s from w)::text,
  'daily', (select json_agg(json_build_object('d', days.d,
      'sessions', coalesce(sd.n, 0), 'visitors', coalesce(sd.vis, 0), 'conversions', coalesce(sd.conv, 0),
      'paid', coalesce(sd.paid, 0), 'direct', coalesce(sd.dir, 0),
      'mobile', coalesce(sd.mob, 0), 'desktop', coalesce(sd.desk, 0),
      'channels', ${jsonEach('sd', CHANNEL_CODES, 'c_')}, 'devices', ${jsonEach('sd', DEVICE_CODES, 'v_')},
      ${CAME_BACK_DAILY}'google', coalesce(sd.ggl, 0),
      'events', coalesce(ed.n, 0)) order by days.d)
    from days left join sd using (d) left join ed using (d)${CAME_BACK_JOIN}),
  'totals', json_build_object(
    'visitors', (select count(distinct visitor_id) from sess),
    'sessions', (select count(*) from sess),
    'conversions', (select count(*) filter (where converted) from sess),
    'events', (select count(*) from ev)),
  'pages', (select coalesce(json_agg(json_build_object('path', p.path, 'events', p.events,
      'visitors', p.visitors, 'avgSeconds', e.avg_s, 'sessions', coalesce(e.n_sess, 0),
      'conversions', coalesce(e.conv, 0), 'daily', s.sp) order by p.events desc, p.path), '[]'::json)
    from pages p left join eng e on e.entry_path = p.path left join spark s on s.path = p.path),
  'countries', (select coalesce(json_agg(json_build_object('label', c, 'value', n) order by n desc, c), '[]'::json) from cn),
  'countrySightings', (select coalesce(sum(n), 0) from cn),
  -- PURCHASES (Home, 2026-10-04). conversions above is sessions.converted — set
  -- at ingest by a purchase-stage event and latched for the visit (CVL-1016: not
  -- "any goal marker", as this said) — so a store's 0 there cannot say on its own whether no one
  -- ordered or whether nothing counts orders. mapped is the stage model having
  -- a purchase stage (purchase_stage_mapped in apps/mcp-server/lib/tools/data.ts);
  -- orders is the window's visits with a purchase-stage event (kpiTotals'
  -- converted_sessions), and null, not 0, when no stage is mapped. today is the
  -- [removed when published: a note that named a real site or a private business detail]
  'purchase', json_build_object('mapped', exists (select 1 from pst),
    -- S14 (CVL-388): the last day an order was recorded at all (UTC), so Home says "set up; the last order was on Oct 5"
    -- instead of claiming tracking is on. CVL-921 S10: read by the stamp ingest put on the event (rollup_daily_stage_visitors,
    -- a row for any day an event landed on the step, a Shopify pixel order with no visit too), not by the keys mapped now:
    -- a key the owner counts today must not turn the days it fired before into results (forward-only, owner Q-S10 A).
    'lastOrderDay', case when exists (select 1 from pst) then (select to_char(max(r.day), 'YYYY-MM-DD')
      from rollup_daily_stage_visitors r where r.workspace_id = $1 and r.stage_id = (select id from pst)) end,
    'orders', case when exists (select 1 from pst) then
      (select count(distinct session_id) from ev where stage_id = (select id from pst)) end,
    -- CVL-388 unstitched orders: the orders with no visit to tie them to, said apart (unstitched-orders-sql.mjs).
    'unstitched', case when exists (select 1 from pst) then
      ${unstitchedJson('(select id, order_id, path from ev where stage_id = (select id from pst) and session_id is null)')} end),
  'today', to_char(now() at time zone ${REPORT_TZ}, 'YYYY-MM-DD'),
  -- The SAME roster WORKSPACES_SQL returns, embedded so the switcher survives a
  -- reload without a second round trip — and therefore the SAME disclosure, on
  -- the route that was actually serving it. /summary already routes in
  -- production (it answers 401 unauthenticated), so while /workspaces was a
  -- theoretical leak behind a 404, every signed-in member of any one workspace
  -- was receiving every tenant's name and session count from HERE.
  --
  -- $2/$3 are the caller, exactly as WORKSPACES_SQL takes them, and the filter
  -- is the same text (rosterCtes above) so the two cannot drift.
  -- coalesce is new and load-bearing: json_agg over no rows is NULL, and an
  -- account with no membership must reach the client as "a roster with nothing
  -- in it", not as a missing key.
  'workspaces', (select coalesce(json_agg(json_build_object('id', r.id, 'name', r.name,
      'sessions', coalesce(c.sessions, 0),
      'lastSeen', to_char(c.last_at at time zone ${reportTz('r.id')}, 'YYYY-MM-DD HH24:MI'),
      'firstDay', ${firstDayOf('r.created_at', 'r.id')}, 'reportZone', ${reportTz('r.id')}, 'siteUrl', r.site_url,
      -- The caller's seat, as WORKSPACES_SQL reads it (CVL-388 S7).
      'role', case when $3::boolean then 'owner' else m.role end,
      'rights', case when $3::boolean then '{}'::text[] else coalesce(m.rights, '{}') end) order by coalesce(c.sessions, 0) desc, r.name, r.id), '[]'::json)
    from roster r left join counts c on c.workspace_id = r.id
    left join workspace_members m on not $3::boolean and m.workspace_id = r.id and m.user_id = $2 and m.removed_at is null),
  'at', to_char(now() at time zone ${REPORT_TZ}, 'HH24:MI:SS')
) blob
`;

// The tenant roster, and the only query here whose parameters describe
// the CALLER rather than a workspace. The dashboard needs a list before it can
// have a selection, and until this existed that list was a hardcoded array in
// the client — which made onboarding a customer a code edit, and silently
// dropped any workspace missing from it.
//
// IT IS FILTERED TO THE CALLER, and that filter is why the parameters exist.
// This used to be a bare `from workspaces w` with no where clause at all: on
// the one call the dashboard makes BEFORE it knows any workspace id, every
// signed-in account received every tenant's name and session count — a
// [removed when published: a note that named a real site or a private business detail]
// today and the route still 404s in production, so nothing has leaked; it is
// fixed before it is routed, not after.
//
//   $1  the caller's GoTrue user id
//   $2  true when the caller is the owner (OWNER_EMAIL) — every workspace
//
// THE MEMBERSHIP RULE IS NOT RE-INVENTED HERE. It is the same
// `workspace_members` row keyed by user id that `hasMembership()` reads in
// staging/api/_lib/gate.mjs, compared the same way (uuid to uuid, no cast), so
// the roster and the per-workspace door can never disagree about one
// workspace. Legacy 0007-era email-only rows carry a NULL user_id and match
// nothing here, exactly as they grant nothing there. A malformed $1 is a query
// error, which the caller turns into a refusal — never a partial roster.
//
// Same shape as the `workspaces` key SUMMARY_SQL embeds, so both paths feed one
// reducer. Busiest first: with no stored preference that is the best guess at
// the one someone wants, and it is a count, not a ranking.
//
// One row per workspace from workspace_stats (rosterCtes, above), and the day
// each site was added (`firstDay`, in its report zone) and that zone (`reportZone`, K3), which is what the frame's range
// picker starts from now that /summary runs on Home only.
export const WORKSPACES_SQL = `
with ${rosterCtes('$1', '$2')}
select coalesce(json_agg(x order by x.sessions desc, x.name asc, x.id), '[]'::json) blob
from (
  select r.id, r.name, coalesce(c.sessions, 0) sessions,
    to_char(c.last_at at time zone ${reportTz('r.id')}, 'YYYY-MM-DD HH24:MI') "lastSeen",
    ${firstDayOf('r.created_at', 'r.id')} "firstDay",
    ${reportTz('r.id')} "reportZone",
    -- CVL-388 S7-1: the site, so a workspace still named the signup default reads as its site (internals/first-load.js named).
    r.site_url "siteUrl",
    -- CVL-388 S7: the caller's seat, so the shell skips reads it would be refused
    -- (internals/seat.js). The platform owner ($2) holds every right.
    case when $2::boolean then 'owner' else m.role end "role",
    case when $2::boolean then '{}'::text[] else coalesce(m.rights, '{}') end "rights"
  from roster r left join counts c on c.workspace_id = r.id
  left join workspace_members m on not $2::boolean and m.workspace_id = r.id and m.user_id = $1 and m.removed_at is null
) x
`;
