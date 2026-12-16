import { REPORT_TZ } from './report-tz-sql.mjs';
import { ERRORS_HOME_VISIT } from './rollup-flag.mjs';
import { dayStart, sketchCountAgg, sketchHash, sketchRows, sthruHour, stateCte } from './rollup-core-sql.mjs';
// The Errors room's read (docs/design/errors-room-2026-09-25.md §9.1, §5.3, §14 "Reads", Q9;
// Task 7 of .superpowers/sdd/errors-room-plan-2026-09-29). Same shape as live-sql.mjs: one row,
// one json `blob` column. $1 = workspace, $2/$3 = nullable dates in the workspace's own timezone
// (both null = all time).
//
// IT READS THE STORED COLUMNS AND DERIVES NOTHING. Ingest stamps every error event with its
// group's fingerprint (`events_v2.issue_fingerprint`) and the classifier and lifecycle write
// owner / kind / status on the group, so nothing here rebuilds a title, parses a frame or casts
// `in_app` — the retired `ERRORS_SQL` did all three, and its `::bool` cast crashed on a forged
// `in_app`. An own visit is stamped 'own:' || fingerprint (Ruling R1): the bare-fingerprint join
// never matches it, so it cannot count, and the `ownVisits` lane reads those rows on their own.
//
// EVERY NUMBER IS OVER ONE WINDOW. `count`, `sessions`, `people` and `daily` are events in the
// window; the stored all-time `event_count` is never read (it is what `ERRORS_SQL` printed beside
// windowed sessions). `count` is in whichever unit the kind has (§5.3): occurrences for an
// exception, page loads for a resource or request — the room words them, this only counts.
// `firstSeen` / `lastSeen` are the issue's own dates, not the window's.
//
// Lanes, needsYou and the set-aside count are over EVERY issue with an event in the window, not
// the 300 the list carries (Ruling R7). Lanes partition that set: set aside (a set-aside owner, or
// status ignored — the classifier's or the owner's rule) first, then the stored owner. Each issue
// carries its `lane`, so the room never re-derives set aside from owner and status itself.
// needsYou is the sidebar badge (Q9): your code, and new, escalating or came back (`regressed`).
//
// QUIET (fix batch m3–4, #6): an `ongoing` issue not seen for more than 7 days (the lifecycle's own
// TRANSITION_AFTER_DAYS) carries `quiet` and is counted and ordered under its own heading, after
// Ongoing. Nothing stored changes: the spec closes an error only on evidence after a fix (Q5, §7.3),
// never on time, so a quiet error stays open and says when it was last seen.
//
// A VISIT THAT RECORDED NO TIME ON THE PAGE IS NOT COUNTED AS A PROBLEM (fix batch m3–4, blocker #1).
// Each issue carries `engaged`: the visits behind it, in the window, whose `sessions.engaged_ms` is
// above zero. The headline (`yoursEngaged`, with `yoursUnengaged` said beside it) and needsYou count
// [removed when published: a note that named a real site or a private business detail]
// 2026-10-04: 60 of 75 Your-code issues were seen only in visits with no recorded time on the page —
// 26 sessions of one page view and seven image failures inside ~15 ms. We cannot prove such a visit was
// automated (a lost leave beacon also reads 0), so the room says what was measured, not why.
// `statusCounts` (each lane by status, every status named) and `setAsideReasons` (the pile by why:
// the classifier's owner first, then the owner's rule, then the owner's own press) are over the same
// set — the room's headings read them, never the capped list (Task 18 fix round 1).
//
// `window.visits` is the denominator of an old-browser error's share of visits in the set-aside pile
// (§4.1; Task 18): every non-internal visit that OVERLAPS the window, so a visit that began before it
// and hit the error inside it sits in both numbers — an issue's `sessions` can never exceed it.
//
// A merged group counts into the group it was merged into, one hop, exactly as ingest counts it
// (packages/db/src/error-ingest.ts `upsertErrorIssue`); a merge whose target is gone counts where
// it landed. Merged groups are not listed.
//
// Timezone: the site's report zone (`workspaces.report_timezone`, report-tz-sql.mjs; CVL-388 S20-2 moved the room
// off the captured browser zone `workspaces.timezone`, which on some sites differs), so an Errors-room day is the
// same day as everywhere else in the app. The window is a half-open range on the raw column, the form
// explore-sql.mjs measured to plan well.
//
// That fallback and the set-aside owners are inlined because this file is vendored to staging and
// cannot import packages/db. apps/web/tests/errors-sql.test.ts holds both to their source: a
// workspace with no timezone must echo `DEFAULT_TIMEZONE`, and every one of `SET_ASIDE_OWNERS` is
// seeded with a status that is not `ignored`, so the owner list alone has to set it aside.
//
// The received_at floor lets Postgres skip the months before the window (events_v2 is partitioned
// by received_at). It is the UTC midnight BEFORE `$2`: the window opens at local midnight in the
// workspace's zone, which no zone puts earlier than 14 hours before UTC midnight, and ingest clamps
// occurred_at to at most 5 minutes after received_at — so it drops no row in the window. It is
// written from `$2` alone, not from `bounds`, because only a bound the planner can see prunes.
const RECEIVED_FLOOR = `($2::date - 1)::timestamp at time zone 'UTC'`;
// CVL-516 (owner 2026-10-31, CVL_ERRORS_HOME_VISIT, rollup-flag.mjs): only errors from visits that are not likely bots,
// as Home and the bill count visits. An error with no visit row (or one that began over a day before the window, the
// join's bound) is kept. Off, every statement is the old one.
const NOT_BOT = ERRORS_HOME_VISIT ? '\n    and not coalesce(s.likely_bot, false)' : '';
/** The rollup grains the room reads: under CVL-516 the day grains of the visits that are not likely bots. */
const G = ERRORS_HOME_VISIT ? { issue: 'issue_home', people: 'issue_people_home' } : { issue: 'issue', people: 'issue_people' };
/** The same rule on a visit already joined as `s` (an inner join: the visit is there). */
const NOT_BOT_S = ERRORS_HOME_VISIT ? ' and not s.likely_bot' : '';

// ONE PAGE PER GROUP (Errors list redesign, brief.json changes 2, 5 and 16). A lane is grouped by status, and
// each group is split in two `part`s: `main`, the issues that reached at least one visit with time on the page,
// and `fold`, the rest (said in words at the end of the lane, never dropped; the Can't see lane is a question
// and never folds). Inside a group the order is people who stayed (`stayedPeople`: the people behind those
// visits), then people, then last seen — so the rows that reached a person who stayed lead, and a burst of
// image failures nobody stayed for does not. The set-aside pile shows no stayed count, so it orders by people.
// `pos` is a row's place in its group; the room lists the first page of every group, set-aside reasons
// included (one read, and the pile can no longer be crowded out of it), and `/errors-rows` (ERRORS_ROWS_SQL)
// the next page of one group, so the payload stays bounded at any volume. Every count stays over every issue.
// CVL-388 S20: the lane and "How sure are we" of an issue_groups row aliased `a` — the SQL twin of
// packages/db/src/error-lane.ts `laneOf` / `howSure` (this file is copied to the deploy as it is, so it cannot
// import that one; packages/db/tests/error-lane.test.ts runs both over every combination). A stackless error
// (an exception none of whose events carried a frame: has_stack false, 0388) is never the app maker's unless the
// owner said so; has_stack null (not known yet) leaves it where its owner puts it.
const stacklessSql = (a) => `(${a}.kind = 'exception' and ${a}.has_stack is false)`;
export const howSureSql = (a) => `case
    when ${a}.owner in ('ours', 'browser', 'network') then null
    when ${a}.owner = 'unknown' or ${stacklessSql(a)} then 'cant_see'
    when ${a}.owner = 'yours' then 'exact_spot' else 'which_app' end`;
export const laneSql = (a) => `case
    when ${a}.owner in ('ours', 'browser', 'network') or ${a}.status = 'ignored' then 'setAside'
    when ${a}.owner = 'unknown' then 'cantSee'
    when coalesce(${a}.owner_source, '') not in ('owner', 'judged') and ${stacklessSql(a)} then 'cantSee'
    when ${a}.owner = 'yours' then 'yours' else 'appMaker' end`;

export const ERRORS_PAGE = 25;

// CVL-388 S20-2 (errors-seer.md item 2): money pages first. A page where people buy or get in touch — its trusted
// type (page-types/trust.ts) one of MONEY_TYPES (packages/db/src/error-lane.ts, held equal by errors-lane-sql.test.ts),
// or a cart or checkout path (often behind a login the crawler never reaches).
export const MONEY_TYPES_SQL = `('product', 'cart', 'checkout', 'contact', 'booking', 'signup')`;
const moneySql = (path) => `(${path} ~ '(^|/)(cart|checkouts?)(/|$)' or exists (select 1 from page_types pt
    where pt.workspace_id = $1 and pt.path_key = cvl_page_path_key(${path})
      and (case when pt.status = 'confirmed' or (pt.status = 'estimated' and pt.platform_certain is true) then pt.type end)
        in ${MONEY_TYPES_SQL}))`;

const ROOM_HEAD = `
with tz as (select coalesce(${REPORT_TZ}, 'Asia/Dubai') as name),
bounds as (select ($2::date)::timestamp at time zone tz.name as lo,
    ($3::date + 1)::timestamp at time zone tz.name as hi
  from tz),
grp as (select g.*, coalesce(t.fingerprint, g.fingerprint) as into_fp
  from issue_groups g
  left join issue_groups t on t.workspace_id = $1 and t.fingerprint = g.merged_into
  -- CVL-513(b): our own tag's failures are ours to fix, never the site's errors (ingest stops filing them; this hides
  -- the groups filed before).
  where g.workspace_id = $1 and g.owner is distinct from 'ours')`;

const RAW_STATS = `ev as materialized (select gr.into_fp as fp, e.session_id, e.visitor_id, e.occurred_at, e.path,
    coalesce(s.engaged_ms, 0) > 0 as engaged
  from events_v2 e
  join grp gr on gr.fingerprint = e.issue_fingerprint
  -- Bounded from $2 alone, like the received_at floor, so the planner reads only the window's visits
  -- by idx_sessions_ws_started; the longest visit in production ran 3 hours, and this keeps two days.
  left join sessions s on s.workspace_id = $1 and s.session_id = e.session_id
    and ($2::date is null or s.started_at >= ${RECEIVED_FLOOR} - interval '1 day')
  cross join bounds b
  where e.workspace_id = $1 and not e.is_internal and e.issue_fingerprint not like 'own:%'
    and ($2::date is null or (e.occurred_at >= b.lo and e.occurred_at < b.hi))
    and ($2::date is null or e.received_at >= ${RECEIVED_FLOOR})${NOT_BOT}),
-- [removed when published: a note that named a real site or a private business detail]
-- 6-day error events by (fp, session) (a 30 MB external merge, past the 8 s timeout); one row per (fp, visit) and one
-- per (fp, person) are hash aggregates, and their counts are the same distinct counts (S20-2's money visits too).
-- A money page is a property of the page, so it is judged once per distinct page of the window and joined
-- [removed when published: a note that named a real site or a private business detail]
-- page joins nothing, so its money is null, as the per-event test made it; bool_or skips a null either way.
ev_money as materialized (select p.path, ${moneySql('p.path')} as money from (select distinct path from ev where path is not null) p),
ev_sess as (select e.fp, e.session_id, count(*)::int n, bool_or(e.engaged) eng, bool_or(m.money) mon
  from ev e left join ev_money m on m.path = e.path group by 1, 2),
ev_ppl as (select fp, visitor_id, bool_or(engaged) eng from ev where visitor_id is not null group by 1, 2),
-- QA-046: the page it happened on most, so two reports with the same words and no file read apart. Ties go to the
-- first path in order, as mode() did.
ev_path as (select distinct on (fp) fp, path from (select fp, path, count(*) c from ev where path is not null group by 1, 2) z
  order by fp, c desc, path),
per as materialized (select a.fp, a.n, a.sessions, a.engaged, coalesce(v.people, 0) as people, coalesce(v.stayed_people, 0) as stayed_people,
    t.path as top_path, a.money_visits
  from (select fp, sum(n)::int as n, count(session_id)::int as sessions,
      count(session_id) filter (where eng)::int as engaged,
      count(session_id) filter (where mon)::int as money_visits from ev_sess group by fp) a
  left join (select fp, count(*)::int as people, count(*) filter (where eng)::int as stayed_people
      from ev_ppl group by fp) v on v.fp = a.fp
  left join ev_path t on t.fp = a.fp),
-- [removed when published: a note that named a real site or a private business detail]
days as materialized (select fp, json_agg(json_build_object('d', to_char(d, 'YYYY-MM-DD'), 'n', n) order by d) as daily
  from (select ev.fp, (ev.occurred_at at time zone tz.name)::date as d, count(*)::int as n
    from ev cross join tz group by 1, 2) z
  group by fp)`;

const ROOM_TAIL = `listed as (select q.*,
    -- The to-do list's words for a fix (owner ruling 2026-10-18): a fix the owner claimed (or a close by hand) is
    -- Fixed — checking until the check confirms it (resolved / stayed_fixed); never "Closed" on a claim. A group
    -- the nightly quiet close resolved (error-quiet-close.ts) reads Went quiet.
    case when q.status = 'resolved' and q.substatus = 'stayed_fixed' then 'confirmed_fixed'
      when q.status = 'resolved' and q.substatus = 'quiet' then 'went_quiet'
      when q.status = 'resolved' or (q.fix_marked_at is not null and q.status not in ('regressed', 'ignored')) then 'fix_claimed'
      when q.quiet then 'quiet' else q.status end as shown,
    case when q.status = 'resolved' and q.substatus = 'stayed_fixed' then 7
      when q.status = 'resolved' and q.substatus = 'quiet' then 6
      when q.status = 'resolved' or (q.fix_marked_at is not null and q.status not in ('regressed', 'ignored')) then 5
      when q.quiet then 4 else case q.status when 'escalating' then 0 when 'regressed' then 1
      when 'new' then 2 when 'ongoing' then 3 else 8 end end as rank
  from (select g.*, p.n, p.sessions, p.people, p.engaged, p.stayed_people, p.top_path, p.money_visits, dy.daily,
      ${laneSql('g')} as lane, ${howSureSql('g')} as how_sure,
      g.status = 'ongoing' and g.last_seen < now() - interval '7 days' as quiet
    from grp g
    join per p on p.fp = g.fingerprint
    left join days dy on dy.fp = g.fingerprint
    where g.into_fp = g.fingerprint) q),
grouped as (select l.*,
    case when l.lane = 'setAside' then case when l.owner in ('ours', 'browser', 'network') then l.owner
        when l.substatus = 'by_rule' then 'by_rule' else 'by_you' end
      else case when l.lane = 'cantSee' or l.engaged > 0 then 'main' else 'fold' end || ':' || l.shown end as grp_key
  from listed l),
ranked as (select g.*, row_number() over (partition by g.lane, g.grp_key
    order by case when g.lane = 'setAside' then 0 else (g.money_visits > 0)::int end desc,
      case when g.lane = 'setAside' then 0 else g.stayed_people end desc, g.people desc, g.last_seen desc,
      g.fingerprint)::int as pos
  from grouped g)`;

/**
 * CVL-388 S20-2 — the same stats from the rollups (CVL_ROLLUP_V389; grains in rollup-v389-grains.mjs), so a big
 * site's room never scans its error events: `issue` (events, sessions sketch, path, device) and `issue_people`
 * (visitors sketch) up to the events watermark, and the raw events received after it (`tail`); `issue_stayed`
 * (visits with time on the page) for the errors that happened up to sessions_through, and raw after it (`so`).
 * A distinct count is the sketch union, never a sum. The room's own zone (tz) groups the UTC hours into days, so a
 * zone that is not whole hours, or a sketch cut short, says so in `estimated` and the reader falls back to raw.
 */
const rollStats = (form, marks = { w: '$4', sthru: '$5' }) => `${stateCte(form, marks)},
r as materialized (select rh.grain, rh.hour, rh.k1, rh.k2, rh.n, rh.ids, rh.ids_cut from rollup_hour rh cross join bounds b
  where rh.workspace_id = $1 and rh.grain in ('${G.issue}', '${G.people}', 'issue_stayed')
    and ($2::date is null or (rh.hour >= (b.lo at time zone 'UTC') and rh.hour < (b.hi at time zone 'UTC')))
    and (rh.grain <> 'issue_stayed' or rh.hour < ${sthruHour('(select sthru from st)')})),
-- A money page is a property of the page, judged once per distinct page of the window (as QA-117's ev_money),
-- [removed when published: a note that named a real site or a private business detail]
r_money as materialized (select p.k2, ${moneySql('p.k2')} as money from (select distinct k2 from r where grain = '${G.issue}' and k2 is not null) p),
tail as materialized (select gr.into_fp fp, e.session_id, e.visitor_id, e.occurred_at, e.path${ERRORS_HOME_VISIT ? ',\n    coalesce(s.engaged_ms, 0) > 0 as engaged' : ''}
  from events_v2 e join grp gr on gr.fingerprint = e.issue_fingerprint cross join bounds b${ERRORS_HOME_VISIT ? `
  left join sessions s on s.workspace_id = $1 and s.session_id = e.session_id
    and s.started_at >= ${dayStart('(select sthru from st) + 1')} - interval '1 day'` : ''}
  where e.workspace_id = $1 and not e.is_internal and e.event_key in ('exception', 'resource_error')
    ${ERRORS_HOME_VISIT
    // CVL-516: the day grains end at sessions_through, so the raw part starts there (as \`so\` does), bots left out.
    ? `and e.occurred_at >= ${dayStart('(select sthru from st) + 1')}
    and e.received_at >= ${dayStart('(select sthru from st) + 1')} - interval '5 minutes'`
    : 'and e.received_at > (select w from st)'}
    and ($2::date is null or (e.occurred_at >= b.lo and e.occurred_at < b.hi))${NOT_BOT}),
${ERRORS_HOME_VISIT
  // CVL-516 (review of #1864): the same events and visit bound as tail's, so its stayed part is read in tail's one scan.
  ? 'so as (select fp, session_id, visitor_id from tail where engaged),'
  : `so as materialized (select gr.into_fp fp, e.session_id, e.visitor_id
  from events_v2 e join grp gr on gr.fingerprint = e.issue_fingerprint cross join bounds b
  join sessions s on s.workspace_id = $1 and s.session_id = e.session_id and s.engaged_ms > 0
    and s.started_at >= ${dayStart('(select sthru from st) + 1')} - interval '1 day'
  where e.workspace_id = $1 and not e.is_internal and e.event_key in ('exception', 'resource_error')
    and e.occurred_at >= ${dayStart('(select sthru from st) + 1')}
    and e.received_at >= ${dayStart('(select sthru from st) + 1')} - interval '5 minutes'
    and ($2::date is null or (e.occurred_at >= b.lo and e.occurred_at < b.hi))),`}
hs as (select gr.into_fp fp, case r.grain when '${G.issue}' then 's' when '${G.people}' then 'p' else 'e' || r.k2 end kind,
      h, r.ids_cut c
    from ${sketchRows('r')} join grp gr on gr.fingerprint = r.k1
  union all select gr.into_fp, 'm', h, r.ids_cut from ${sketchRows('r')} join grp gr on gr.fingerprint = r.k1
    join r_money rm on rm.k2 = r.k2 and rm.money
    where r.grain = '${G.issue}'
  union all select fp, 'm', case when session_id is not null then ${sketchHash('session_id')} end, false from tail
    where ${moneySql('path')}
  union all select fp, 's', case when session_id is not null then ${sketchHash('session_id')} end, false from tail
  union all select fp, 'p', ${sketchHash('visitor_id')}, false from tail
  union all select fp, 'es', case when session_id is not null then ${sketchHash('session_id')} end, false from so
  union all select fp, 'ev', ${sketchHash('visitor_id')}, false from so),
hc as (select fp, kind, ${sketchCountAgg('h', 'c')}::int x, coalesce(bool_or(c), false) cut from hs group by fp, kind),
evn as (select x.fp, (x.at at time zone tz.name)::date d, x.path, sum(x.n)::int n
  from (select gr.into_fp fp, r.hour at time zone 'UTC' at, r.k2 path, r.n from r join grp gr on gr.fingerprint = r.k1
        where r.grain = '${G.issue}'
        union all select fp, occurred_at, path, 1 from tail) x cross join tz group by 1, 2, 3),
-- The page it happened on most in one pass (ties to the first path, as before), and per materialized so
-- [removed when published: a note that named a real site or a private business detail]
-- found on the raw path.
evn_path as (select distinct on (fp) fp, path from (select fp, path, sum(n) c from evn where path is not null group by 1, 2) z
  order by fp, c desc, path),
per as materialized (select n.fp, n.n, coalesce(c.s, 0) sessions, coalesce(c.p, 0) people, coalesce(c.es, 0) engaged,
    coalesce(c.ev, 0) stayed_people, tp.path top_path, coalesce(c.m, 0) money_visits, dy0.daily
  from (select fp, sum(n)::int n from evn group by fp) n
  left join (select fp, max(x) filter (where kind = 's') s, max(x) filter (where kind = 'p') p,
      max(x) filter (where kind = 'es') es, max(x) filter (where kind = 'ev') ev, max(x) filter (where kind = 'm') m
    from hc group by fp) c on c.fp = n.fp
  left join evn_path tp on tp.fp = n.fp
  left join (select fp, json_agg(json_build_object('d', to_char(d, 'YYYY-MM-DD'), 'n', n) order by d) as daily
    from (select fp, d, sum(n)::int n from evn group by 1, 2) z group by fp) dy0 on dy0.fp = n.fp)`;

// CVL-486: the rollup's per carries daily, so its listed joins per alone. grp's filter gives the planner a one-row
// [removed when published: a note that named a real site or a private business detail]
const ROOM_TAIL_ROLL = [['dy.daily,', 'p.daily,'], ['\n    left join days dy on dy.fp = g.fingerprint', '']]
  .reduce((sql, [from, to]) => {
    if (!sql.includes(from)) throw new Error(`errors-sql: ROOM_TAIL no longer has ${JSON.stringify(from)}`);
    return sql.replace(from, to);
  }, ROOM_TAIL);

/** Whether the rollup read must hand back to raw: a sketch cut short, or a zone whose days do not fall on UTC hours. */
const ROLL_ESTIMATED = `case when (select bool_or(cut) from hc) then 'issues'
    when (select (extract(epoch from (now() at time zone name) - (now() at time zone 'UTC')) / 60)::int % 60 <> 0 from tz)
      then 'zone' end`;

const roomCtes = (stats, tail = ROOM_TAIL) => `${ROOM_HEAD},
${stats},
${tail}`;
const ROOM_CTES = roomCtes(RAW_STATS);

const ISSUE_JSON = `json_build_object(
      'fingerprint', l.fingerprint, 'kind', l.kind, 'owner', l.owner, 'ownerReason', case when l.owner_reason = 'jev' then 'estimate' else l.owner_reason end,
      -- The stored 'jev' is internal (owner ruling 2026-10-14): the page is told 'estimate'.
      'ownerSource', case when l.owner_source = 'jev' then 'estimate' else l.owner_source end, 'status', l.status, 'substatus', l.substatus,
      'title', l.title, 'culprit', l.culprit, 'level', l.level, 'page', l.top_path, 'moneyVisits', l.money_visits,
      'firstSeen', to_char(l.first_seen at time zone tz.name, 'YYYY-MM-DD'),
      'lastSeen', to_char(l.last_seen at time zone tz.name, 'YYYY-MM-DD'),
      'count', l.n, 'sessions', l.sessions, 'people', l.people, 'engaged', l.engaged,
      'stayedPeople', l.stayed_people, 'quiet', l.quiet,
      'part', case when l.lane = 'setAside' then null else split_part(l.grp_key, ':', 1) end, 'pos', l.pos,
      'daily', coalesce(l.daily, '[]'::json),
      'fixMarkedAt', to_char(l.fix_marked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'fixMarkerSource', l.fix_marker_source,
      'mergedInto', null::text, 'lane', l.lane, 'howSure', l.how_sure
    )`;

const STATUS_KEYS = `(values ('escalating'), ('regressed'), ('new'), ('ongoing'), ('quiet'), ('fix_claimed'), ('went_quiet'), ('confirmed_fixed')) st(status)`;
const LANE_KEYS = `(values ('yours'), ('appMaker'), ('cantSee')) ln(lane)`;
const partCounts = (part) => `(select json_object_agg(st.status,
        (select count(*)::int from grouped x where x.lane = ln.lane and x.grp_key = '${part}:' || st.status))
      from ${STATUS_KEYS})`;

export const ERRORS_ROOM_SQL = `${ROOM_CTES},
own as (select substr(e.issue_fingerprint, 5) as fp, e.occurred_at,
    case when e.event_key = 'exception' then 'exception'
      when e.properties->>'kind' = 'http' then 'request' else 'resource' end as kind,
    left(nullif(btrim(regexp_replace(case
      when e.event_key = 'exception' then concat_ws(': ',
        nullif(e.properties->'exception'->>'type', ''),
        nullif(coalesce(e.properties->'exception'->>'value', e.properties->>'message'), ''))
      when e.properties->>'kind' = 'http' then concat_ws(' ', e.properties->>'status',
        split_part(split_part(e.properties->>'url', '?', 1), '#', 1))
      else split_part(split_part(e.properties->>'url', '?', 1), '#', 1) end,
      '[[:space:][:cntrl:]]+', ' ', 'g')), ''), 280) as title
  from events_v2 e cross join bounds b
  where e.workspace_id = $1 and e.issue_fingerprint like 'own:%'
    and ($2::date is null or (e.occurred_at >= b.lo and e.occurred_at < b.hi))
    and ($2::date is null or e.received_at >= ${RECEIVED_FLOOR})
    and not exists (select 1 from issue_groups g
      where g.workspace_id = $1 and g.fingerprint = substr(e.issue_fingerprint, 5)))
select json_build_object(
  'issues', (select coalesce(json_agg(${ISSUE_JSON} order by l.rank, l.last_seen desc, l.fingerprint), '[]'::json)
    from (select * from ranked where pos <= ${ERRORS_PAGE}) l cross join tz),
  'lanes', (select json_build_object(
      'yours', count(*) filter (where lane = 'yours')::int,
      'appMaker', count(*) filter (where lane = 'appMaker')::int,
      'cantSee', count(*) filter (where lane = 'cantSee')::int,
      'setAside', count(*) filter (where lane = 'setAside')::int)
    from listed),
  'yoursEngaged', (select count(*)::int from listed where lane = 'yours' and engaged > 0),
  'yoursUnengaged', (select count(*)::int from listed where lane = 'yours' and engaged = 0),
  'stayed', (select json_build_object(
      'yours', count(*) filter (where lane = 'yours' and engaged > 0)::int,
      'appMaker', count(*) filter (where lane = 'appMaker' and engaged > 0)::int,
      'cantSee', count(*) filter (where lane = 'cantSee' and engaged > 0)::int)
    from listed),
  'needsYou', (select count(*)::int from listed
    where lane = 'yours' and status in ('new', 'escalating', 'regressed') and engaged > 0),
  'statusCounts', (select json_object_agg(ln.lane, (select json_object_agg(st.status,
        (select count(*)::int from listed x where x.lane = ln.lane and x.shown = st.status))
      from ${STATUS_KEYS}))
    from ${LANE_KEYS}),
  'groupCounts', (select json_object_agg(ln.lane,
      json_build_object('main', ${partCounts('main')}, 'fold', ${partCounts('fold')}))
    from ${LANE_KEYS}),
  'setAsideReasons', (select json_build_object(
      'ours', count(*) filter (where owner = 'ours')::int,
      'browser', count(*) filter (where owner = 'browser')::int,
      'network', count(*) filter (where owner = 'network')::int,
      'byRule', count(*) filter (where owner not in ('ours', 'browser', 'network') and substatus = 'by_rule')::int,
      'byYou', count(*) filter (where owner not in ('ours', 'browser', 'network')
        and substatus is distinct from 'by_rule')::int)
    from listed where lane = 'setAside'),
  'ownVisits', (select coalesce(json_agg(json_build_object(
      'fingerprint', o.fp, 'kind', o.kind, 'title', o.title, 'count', o.n,
      'lastSeen', to_char(o.last at time zone tz.name, 'YYYY-MM-DD')
    ) order by o.last desc, o.fp), '[]'::json)
    from (select fp, count(*)::int as n, max(occurred_at) as last,
        (array_agg(kind order by occurred_at desc))[1] as kind,
        (array_agg(title order by occurred_at desc))[1] as title
      from own group by fp order by max(occurred_at) desc, fp limit 300) o cross join tz),
  'rollout', (select json_build_object(
      'ranAt', to_char(r.ran_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'before', r.before, 'after', r.after)
    from error_backfill_runs r where r.workspace_id = $1 and r.dismissed_at is null
    order by r.ran_at desc, r.id desc limit 1),
  -- Every non-internal visit overlapping the window, bounded below from $2 alone as the event join is, so
  -- the read stays on idx_sessions_ws_started (brief.json change 16; the longest visit ran 3 hours).
  'window', (select json_build_object('from', to_char($2::date, 'YYYY-MM-DD'),
      'to', to_char($3::date, 'YYYY-MM-DD'), 'timezone', tz.name,
      'visits', (select count(*)::int from sessions s cross join bounds b
        where s.workspace_id = $1 and not s.is_internal and s.is_visit and not s.likely_bot
          and ($2::date is null or (s.started_at >= ${RECEIVED_FLOOR} - interval '1 day'
            and s.started_at < b.hi and s.last_at >= b.lo)))) from tz)
) blob`;

// The next page of one group (/errors-rows): $4 the lane, $5 its group — `main:<status>` or `fold:<status>`,
// or a set-aside reason — and $6 how many of it are already shown. Same window, same rows, same order.
export const ERRORS_ROWS_SQL = `${ROOM_CTES}
select json_build_object('issues', (select coalesce(json_agg(${ISSUE_JSON} order by l.pos), '[]'::json)
  from (select * from ranked where lane = $4 and grp_key = $5 and pos > $6::int and pos <= $6::int + ${ERRORS_PAGE}) l
  cross join tz)) blob`;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ROW_LANES = new Set(['yours', 'appMaker', 'cantSee', 'setAside']);
const LANE_GROUP_RE = /^(main|fold):(escalating|regressed|new|ongoing|quiet|fix_claimed|went_quiet|confirmed_fixed)$/;
const PILE_GROUP_RE = /^(ours|browser|network|by_rule|by_you)$/;

/** /errors-rows' parameters after the workspace: the window (as /errors takes it), the lane, one of its
 *  groups, and an offset that is a whole number of pages. Anything else throws, which the server answers 400. */
export function errorsRowsParams(url) {
  const from = url.searchParams.get('from');
  const to = from == null ? null : (url.searchParams.get('to') ?? from);
  if (from != null && (!DAY_RE.test(from) || !DAY_RE.test(to))) throw new Error('bad dates');
  const lane = url.searchParams.get('lane');
  const group = url.searchParams.get('group') ?? '';
  const offset = url.searchParams.get('offset') ?? '';
  if (!ROW_LANES.has(lane)) throw new Error('bad lane');
  if (!(lane === 'setAside' ? PILE_GROUP_RE : LANE_GROUP_RE).test(group)) throw new Error('bad group');
  if (!/^\d{1,6}$/.test(offset) || Number(offset) % ERRORS_PAGE !== 0) throw new Error('bad offset');
  return [from, to, lane, group, Number(offset)];
}

// The sidebar badge (Q9; Task 18 fix round 1). The room's all-time `needsYou`, read from
// `issue_groups` first, so a dashboard load no longer runs the whole room to draw one number. Same
// definition — your code, and new, escalating or came back, and (blocker #1) at least one event, its
// own or a group's merged into it, from a visit that recorded time on the page — and the same merge
// rule: a group merged into a live group counts there, one whose target is gone counts where it landed.
// The engaged check reads only the few groups that pass the rest; `received_at` from each source
// group's own first day (ingest clamps occurred_at to 5 minutes after it) drops no row.
// apps/web/tests/errors-sql.test.ts holds the two equal.
export const ERRORS_BADGE_SQL = `
select json_build_object('needsYou', (select count(*)::int from issue_groups g
  where g.workspace_id = $1 and ${laneSql('g')} = 'yours' and g.status in ('new', 'escalating', 'regressed')
    and (g.merged_into is null or not exists (select 1 from issue_groups t
      where t.workspace_id = $1 and t.fingerprint = g.merged_into))
    and (exists (select 1 from events_v2 e
        join sessions s on s.workspace_id = $1 and s.session_id = e.session_id and s.engaged_ms > 0${NOT_BOT_S}
        where e.workspace_id = $1 and e.issue_fingerprint = g.fingerprint and not e.is_internal
          and e.received_at >= g.first_seen - interval '1 day')
      or exists (select 1 from issue_groups src
        join events_v2 e on e.workspace_id = $1 and e.issue_fingerprint = src.fingerprint
          and not e.is_internal and e.received_at >= src.first_seen - interval '1 day'
        join sessions s on s.workspace_id = $1 and s.session_id = e.session_id and s.engaged_ms > 0${NOT_BOT_S}
        where src.workspace_id = $1 and src.merged_into = g.fingerprint)))) blob`;

// CVL-388 S20-2: the room and its next page from the rollups (rollup-read.mjs READS 'errors' / 'errors-rows'), the
// raw statements with their stats swapped and `estimated` added; the marks follow the raw parameters.
const swapStats = (sql, form, marks) => sql.replace(ROOM_CTES, roomCtes(rollStats(form, marks), ROOM_TAIL_ROLL));
export const errorsRoomRollupSql = (form) => swapStats(ERRORS_ROOM_SQL, form, { w: '$4', sthru: '$5' })
  .replace("\nselect json_build_object(\n  'issues',", `\nselect json_build_object(\n  'estimated', ${ROLL_ESTIMATED},\n  'issues',`);
export const errorsRowsRollupSql = (form) => swapStats(ERRORS_ROWS_SQL, form, { w: '$7', sthru: '$8' })
  .replace("select json_build_object('issues',", `select json_build_object('estimated', ${ROLL_ESTIMATED}, 'issues',`);

// [removed when published: a note that named a real site or a private business detail]
// the rollup read's per-issue counts for one window, [ws, from, to, w, sthru], with the `estimated` the read would
// carry and the grouping it was read under.
/** Slack before a stored window's computed_at: an ingest transaction open across the build commits rows stamped before it. */
export const ERRORS_SNAP_SLACK = `interval '5 minutes'`;
/**
 * A digest of how the site's ($1) events are grouped: each merge as it resolves (a target since deleted resolves to
 * the group itself), the groups that are our own tag's (never the site's), the last classifier re-run that re-stamped
 * fingerprints, and the newest rule version. A stored window is read only under the grouping it was built with.
 *
 * CVL-911 (Bugs Lead's key, 14 Nov): a merge or an 'ours' mark counts only when its SOURCE group is in the window
 * (`held`, a relation of fp) or was first seen by `cut` (the window's computed_at less the slack). A group first seen
 * after that, and not in the window, has no events in the stored counts: its merge into a family the window holds
 * leaves that family's stored count as it was (as any held issue's new events do), and into one it does not hold the
 * family is counted live (newFps). Before, each such auto-merge sent every stored window live (20-23 s).
 * ponytail: an owner split (merged_into back to null) of a source first seen in the slack before the build, not in the
 * window, before the next build, counts it twice (live, and in its family's stored row) until that build. Add the
 * owner's merge actions to the digest if that shows.
 */
export const mergesSql = (cut, held) => {
  const counts = (g) => `(${g}.first_seen <= ${cut} or ${g}.fingerprint in (${held}))`;
  return `md5(coalesce((select string_agg(g.fingerprint || '>' || coalesce(t.fingerprint, g.fingerprint), ','
      order by g.fingerprint)
    from issue_groups g left join issue_groups t on t.workspace_id = $1 and t.fingerprint = g.merged_into
    where g.workspace_id = $1 and g.merged_into is not null and ${counts('g')}), '')
  || '|' || coalesce((select string_agg(o.fingerprint, ',' order by o.fingerprint) from issue_groups o
    where o.workspace_id = $1 and o.owner = 'ours' and ${counts('o')}), '')
  || '|' || coalesce((select max(ran_at)::text from error_backfill_runs where workspace_id = $1), '')
  || '|' || coalesce((select max(rules_version) from issue_groups where workspace_id = $1), ''))`;
};
// computed_at is the build transaction's now() (errors-snapshot.mjs UPSERT_SQL), so now() is the same cut.
export const ERRORS_SNAP_BUILD_SQL = `${ROOM_HEAD},
${rollStats('params', { w: '$4', sthru: '$5' })}
select coalesce(json_agg(p), '[]'::json) as stats, ${ROLL_ESTIMATED} as estimated,
  ${mergesSql(`now() - ${ERRORS_SNAP_SLACK}`, 'select fp from per')} as merges from per p`;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * age, rather than a live read past the 8 s box that is refused too_slow. Past it, the live read, as before. A stored
 * window older than its tier's own max_age_min says `stale` in the payload; the caption already says "updated N ago".
 */
export const ERRORS_SNAP_STALE_MAX_MIN = 120;
/** At most this many issues are counted live beside a stored window; past it the room reads live. */
export const ERRORS_SNAP_NEW_MAX = 200;
/**
 * The issues (merge targets as they resolve) with an error event RECEIVED since the window `s` was computed, less the
 * slack, that it does not hold (`held`, a relation of its fps, read once: a NOT IN over the stored jsonb re-read all
 * [removed when published: a note that named a real site or a private business detail]
 * (idx_events_v2_ws_key_time).
 */
const newFps = (s, held, from = '') => `select distinct coalesce(t.fingerprint, g.fingerprint) as fp
  from events_v2 e ${from} join issue_groups g on g.workspace_id = $1 and g.fingerprint = e.issue_fingerprint
  left join issue_groups t on t.workspace_id = $1 and t.fingerprint = g.merged_into
  where e.workspace_id = $1 and e.event_key = any (array['exception', 'resource_error'])
    and e.received_at > ${s}.computed_at - ${ERRORS_SNAP_SLACK}
    and not exists (select 1 from ${held} h where h.fp = coalesce(t.fingerprint, g.fingerprint))`;

/**
 * The raw room's counts (RAW_STATS) under other names, over `grp_new` only: the issues new to the stored window, their
 * events read by fingerprint (idx_events_v2_issue_cover). Joined to grp_new alone, the planner took grp_new's guess of
 * [removed when published: a note that named a real site or a private business detail]
 * cannot land in one.
 */
const NEW_STATS = [['ev', 'nev'], ['ev_money', 'nev_money'], ['ev_sess', 'nev_sess'], ['ev_ppl', 'nev_ppl'],
  ['ev_path', 'nev_path'], ['per', 'nper'], ['days', 'ndays']]
  .reduce((sql, [a, b]) => sql.replace(new RegExp(`\\b${a}\\b`, 'g'), b),
    RAW_STATS.split('\n').filter((l) => !/^\s*--/.test(l)).join('\n'))
  .replace('join grp gr on', 'join grp_new gr on')
  .replace('where e.workspace_id = $1 and not e.is_internal',
    'where e.workspace_id = $1 and e.issue_fingerprint = any (array(select fingerprint from grp_new)) and not e.is_internal');
if (NEW_STATS.includes('join grp gr') || !NEW_STATS.includes('join grp_new gr') || !NEW_STATS.includes('any (array(select fingerprint from grp_new))')) {
  throw new Error('errors-sql: RAW_STATS no longer joins grp gr, or reads its events another way');
}

/**
 * A stored window's counts as `per`: status, lane and owner are read live with them. An issue new to the window
 * (newFps) is counted live from its own events (idx_events_v2_issue_cover), so it shows at once as it does on the
 * sidebar badge. An issue the window holds keeps its stored counts until the next build ("updated N min ago").
 */
const SNAP_STATS = `snap as materialized (select s.built_at, s.computed_at, s.max_age_min, s.stats from errors_room_snapshot s
  where s.workspace_id = $1 and s.from_day = $2::date and s.to_day = $3::date),
snap_per as materialized (select x.* from snap cross join jsonb_to_recordset(snap.stats) as x(fp text, n int, sessions int,
    people int, engaged int, stayed_people int, top_path text, money_visits int, daily json)),
grp_new as materialized (select gr.* from grp gr where gr.into_fp in (${newFps('snap', 'snap_per', 'cross join snap')})),
${NEW_STATS},
per as materialized (select * from snap_per
  union all select n.fp, n.n, n.sessions, n.people, n.engaged, n.stayed_people, n.top_path, n.money_visits, d.daily
    from nper n left join ndays d on d.fp = n.fp)`;
const snapRoom = (sql) => sql.replace(ROOM_CTES, roomCtes(SNAP_STATS, ROOM_TAIL_ROLL));
/** When the stored counts were worked out (a re-date does not move it), for the room's "updated N min ago". */
const SNAP_AT = `(select to_char(computed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') from snap)`;
/** CVL-873: past its tier's own age (served only because it is under ERRORS_SNAP_STALE_MAX_MIN). */
const SNAP_STALE = `(select built_at <= now() - make_interval(mins => max_age_min) from snap)`;
/** The room and its next page from a stored window: the raw parameters, nothing after them. */
export const errorsRoomSnapSql = snapRoom(ERRORS_ROOM_SQL)
  .replace("\nselect json_build_object(\n  'issues',", `\nselect json_build_object(\n  'snapshotAt', ${SNAP_AT},\n  'stale', ${SNAP_STALE},\n  'issues',`);
export const errorsRowsSnapSql = snapRoom(ERRORS_ROWS_SQL);
/**
 * Whether [ws, from, to] has a stored window fresh enough to read (CVL-873: up to ERRORS_SNAP_STALE_MAX_MIN, its age said),
 * built under the site's grouping as it is now, with
 * at most ERRORS_SNAP_NEW_MAX issues new to it.
 */
export const ERRORS_SNAP_FRESH_SQL = `with held as materialized (select x->>'fp' as fp from errors_room_snapshot s0
    cross join jsonb_array_elements(s0.stats) x where s0.workspace_id = $1 and s0.from_day = $2::date and s0.to_day = $3::date)
select 1 as ok from errors_room_snapshot s
  where s.workspace_id = $1 and s.from_day = $2::date and s.to_day = $3::date
    and s.built_at > now() - make_interval(mins => greatest(s.max_age_min, ${ERRORS_SNAP_STALE_MAX_MIN})) and s.merges = ${mergesSql(`s.computed_at - ${ERRORS_SNAP_SLACK}`, 'select fp from held')}
    and (select count(*) from (${newFps('s', 'held')}) n) <= ${ERRORS_SNAP_NEW_MAX}`;
