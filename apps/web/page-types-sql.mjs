// THE PAGE TYPES ROOM'S READS (Page types epic, slice PT8; cvl-pt-work ARCHITECTURE H0):
//   GET /page-types        the room: coverage, the Needs you lane, the type cards, a card's table
//   GET /page-types-badge  the sidebar's count: Needs-you pages a visitor reached
// and PT11's:
//   GET /page-types-report Paths grouped by page type, over the picked dates, with the room's own
//                          coverage line beside it (the same CTEs and fields, so it cannot disagree)
//   VISITED_UNSORTED_SQL   the page-types job's list of visited addresses no crawl has read
//
// [removed when published: a note that named a real site or a private business detail]
// picker (ARCHITECTURE R11), so the room and its badge state their own window. They come from the
// daily rollup (grain 'path', m = page views) while the site's rollup is ready, up to its
// watermark, and from the raw page views received after it; own visits never count. A view counts
// for the page whose path key (cvl_page_path_key, 0311) its address has, so /Pages/Bespoke?x=1 and
// /pages/bespoke/ are one page. Every share the room shows is over `views`: every page view in the
// window, on a typed page or not.
//
// NOTHING INTERNAL LEAVES: the store's platform_certain, basis, rules_type, asked_type,
// fingerprint and run_id are never selected. A page's two readings are said in the fixed type
// order the store keeps them in, and their facts are page facts (packages/db/src/page-types/why.ts).
//
// $1 workspace; the room's $2 is a card's type (one of the 17, 'not_sorted', or 'custom:<id>' for a type
// of the owner's own, PT24), or null for none.
//
// PT24: YOUR OWN PAGE TYPES ARE DISPLAYED, NEVER DECIDED ON. A page of the owner's type keeps its
// parent in page_types.type; these reads name the owner's type (CUSTOM_TYPE_JOIN) where they show a
// type, and the parent's card and group leave those pages out, so cards and groups still add up.
import { HOUR_ALIGNED_SQL, dayHour, dayStart, hoursOf, sthruHour } from './rollup-core-sql.mjs';
import { REPORT_TZ, reportDayStart } from './report-tz-sql.mjs';
import { lostViews } from './lost-views-sql.mjs';

/** What `?type=` may name: the 17 types (packages/db/src/page-types/types.ts PAGE_TYPES), or Not sorted yet. */
export const ROOM_TYPE_PARAM = [
  'home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup', 'contact', 'booking', 'service',
  'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'search', 'other', 'not_sorted',
];

/** The types alone, in their fixed order (ROOM_TYPE_PARAM without Not sorted yet): the order cards and groups tie-break on. */
const TYPE_ORDER = ROOM_TYPE_PARAM.slice(0, -1);

/** A type of the owner's own, as `?type=` names it (PT24): custom:<its id>. */
export const CUSTOM_PARAM_RE = /^custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** server.mjs `extra` for /page-types: [type | null]; anything outside the list is a 400. */
export function roomTypeParam(url) {
  const type = url.searchParams.get('type');
  if (type == null || type === '') return [null];
  if (!ROOM_TYPE_PARAM.includes(type) && !CUSTOM_PARAM_RE.test(type)) throw new Error('bad page type');
  return [type];
}

/** The window's days. */
export const WINDOW_DAYS = 30;
/** The lane and a table list this many pages, most visited first; the counts are always whole. */
export const LANE_LIMIT = 200;
export const ROWS_LIMIT = 500;
/** The badge names this many of its pages, so the room's answers can take them off at once. */
export const BADGE_PATHS = 200;

/**
 * CTE `st (w, sthru)`: the site's rollup watermarks — the page views received up to `w` and the
 * visits started up to the writer's day `sthru` are in the rollups — while its rollup is ready and the hourly
 * rows divide into the site's report days (K4: a whole-hour zone); both null otherwise, and every figure is
 * read from the raw rows (the raw fallback).
 */
/** `st (w, sthru)`: the rollup watermarks of workspace $1, null while not ready (shared with friction-sql.mjs, QA-084). */
export const stateCte = `st as (select case when s.status = 'ready' and ${HOUR_ALIGNED_SQL} then s.events_wm end w,
    case when s.status = 'ready' and ${HOUR_ALIGNED_SQL} then s.sessions_through end sthru
  from (select 1) one left join rollup_state s on s.workspace_id = $1)`;

/**
 * CTEs `<name>_pv`, `<name>_p (path, k, n)` and `<name> (k, views)`: page views over the report days
 * [from, to] (date expressions) — per tracked address, with its path key, then per path key. The daily
 * rollup (grain 'path', hourly since K4) up to the watermark, the raw page views received after it. Needs `st`.
 */
/**
 * The tail's lower bound as the SQL writes it: the watermark `st.w`, or every event while the rollup is not ready.
 * [removed when published: a note that named a real site or a private business detail]
 * month) it walked the 30-day occurred_at range and filtered received_at row by row (8 s, 502). The server's routes
 * read `st.w` first (PAGE_TYPES_TAIL_STATE_SQL) and put it in as a literal (tailBoundLiteral), so the tail is an index
 * range on (workspace_id, event_key, received_at). Readers outside the server keep the expression: same answer.
 */
export const TAIL_BOUND = `coalesce((select w from st), '-infinity'::timestamptz)`;

/** `st.w` for workspace $1, exactly as every statement here computes it (null = not ready: every event is tail). */
export const PAGE_TYPES_TAIL_STATE_SQL = `with ${stateCte} select w from st`;

/**
 * TAIL_BOUND as a constant: the watermark read by PAGE_TYPES_TAIL_STATE_SQL, or -infinity when there is none.
 * It is inlined into SQL, so only a timestamp passes: a Date, or a string of strict ISO/Postgres timestamp shape that
 * parses to a real instant. What is written is always Date#toISOString() of that instant (to the µs when the input has them), never the input text.
 */
export function tailBoundLiteral(w) {
  if (w === null || w === undefined) return `'-infinity'::timestamptz`;
  let at;
  let frac = null;
  if (w instanceof Date) at = w;
  else if (typeof w === 'string') {
    const m = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(Z|[+-]\d{2}(:?\d{2})?)$/.exec(w);
    if (m) {
      at = new Date(w.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00'));
      frac = m[1] ?? null;
    }
  }
  if (!at || Number.isNaN(at.getTime())) throw new Error('not a watermark');
  // CVL-388 QA-101 (Pane 4): written from the parsed instant, never the input text. A microsecond watermark keeps its
  // digits (an offset never changes the fraction): through the Date alone it would truncate to the millisecond, and the
  // tail would count (w_ms, w] twice.
  const iso = at.toISOString();
  return frac && frac.length > 3 ? `'${iso.slice(0, 20)}${frac.padEnd(6, '0')}Z'::timestamptz` : `'${iso}'::timestamptz`;
}

/** `sql` with its tail bound as a constant (see TAIL_BOUND). */
export const withTailBound = (sql, w) => sql.split(TAIL_BOUND).join(tailBoundLiteral(w));

// CVL-521: views also count a lost-pageview visit's landing as one view of its entry page (lost-views-sql.mjs).
const viewsOver = (name, from, to) => `${name}_pv as (
  select k1 path, m n from rollup_hour
   where workspace_id = $1 and grain = 'path' and m > 0 and (select w from st) is not null
     and ${hoursOf(from, to)}
  union all
  select path, 1 from events_v2
   where workspace_id = $1 and not is_internal and event_key = 'pageview'
     and received_at > ${TAIL_BOUND}
     and received_at >= ${reportDayStart(from)} - interval '5 minutes'
     and occurred_at >= ${reportDayStart(from)} and occurred_at < ${reportDayStart(`${to} + 1`)}
  union all
  select path, n from (${lostViews(reportDayStart(from), reportDayStart(`${to} + 1`))}) l),
${name}_p as materialized (
  select path, public.cvl_page_path_key(path) k, n
    from (select path, sum(n)::bigint n from ${name}_pv where path is not null and path <> '' group by 1) by_path),
${name} as materialized (select k, sum(n)::bigint views from ${name}_p group by 1)`;

/** CTEs `win (f, t)`, `st` and `v (k, views)`: page views per path key over the room's window. */
const viewsCtes = `win as (select (now() at time zone ${REPORT_TZ})::date - ${WINDOW_DAYS - 1} f, (now() at time zone ${REPORT_TZ})::date t),
${stateCte},
${viewsOver('v', '(select f from win)', '(select t from win)')}`;

/**
 * The same window and page views, for a reader outside this file: Show me's visit share (PT9,
 * packages/db/src/page-types/owner-rules.ts previewRule), so it is counted exactly as the room counts.
 * $1 is the workspace.
 */
export const PAGE_VIEWS_CTES = viewsCtes;

const reasonOf = (alias) => `case when ${alias}.not_sorted_reason = 'not_reachable' and ${alias}.path_key ~ '(^|/)checkouts?(/|$)'
    then 'behind_checkout' else ${alias}.not_sorted_reason end`;

/**
 * Who set a page, as a reader says it (PT19, F-Q8): a page your rule holds, when a connected app made
 * the rule, is "set by <app>" — set_by 'app' with the rule's app name; every other page as stored.
 * `t` is page_types, `pr` the page_type_rules row of t.set_by_rule (PAGE_TYPE_RULE_JOIN).
 */
export const SET_BY_COLUMNS = `case when t.set_by = 'your_rule' and pr.created_kind = 'app' then 'app' else t.set_by end as set_by,
         case when t.set_by = 'your_rule' and pr.created_kind = 'app' then pr.created_label else t.set_by_label end as set_by_label`;
export const PAGE_TYPE_RULE_JOIN = 'left join page_type_rules pr on pr.workspace_id = t.workspace_id and pr.id = t.set_by_rule';

/**
 * PT24: the owner's own type of page_types `t`, live only (a retired one's pages no longer carry it):
 * `ct.id` and `ct.name`. Its name is the owner's text; every surface draws it as text.
 */
export const CUSTOM_TYPE_JOIN = 'left join page_type_custom ct on ct.workspace_id = t.workspace_id and ct.id = t.custom_type_id and ct.retired_at is null';

/**
 * THE HEADLINE, ONE DEFINITION (PT8's room and PT11's coverage line on Paths): CTEs `j` (every store
 * row with its views in the room's window), `run` and `typing` (a read of the site under way) and `cr`
 * (the crawl's state); and the fields they make — window, views, typedViews, counts, crawl. Both reads
 * put exactly these in their payload, so Paths' coverage line and the room's headline cannot disagree.
 * A list crawl (`source = 'list'`, a handful of addresses — the SEO room's, or the page-types job's
 * visited addresses) is not a read of the site: the headline does not turn into "Reading your site".
 */
const headCtes = `j as materialized (
  select t.path_key, t.url, t.status, t.type, t.candidates, t.facts, t.not_sorted_reason, t.set_by_user, ${SET_BY_COLUMNS},
         coalesce(v.views, 0)::bigint views, ct.id custom_id, ct.name custom_name
    from page_types t left join v on v.k = t.path_key ${PAGE_TYPE_RULE_JOIN} ${CUSTOM_TYPE_JOIN}
   where t.workspace_id = $1),
run as (select summary from seo_audit_runs
   where workspace_id = $1 and status = 'posted' and source <> 'list' and started_at > now() - interval '1 day'
   order by started_at desc limit 1),
typing as (select p.pages from page_type_runs p
   where p.workspace_id = $1 and p.status in ('queued', 'running') and p.started_at > now() - interval '1 day'
     and not exists (select 1 from seo_audit_runs l where l.workspace_id = $1 and l.task_id = p.run_id and l.source = 'list')
   order by p.started_at desc limit 1),
cr as (select
    exists (select 1 from run) or exists (select 1 from typing) reading,
    (select case when jsonb_typeof(summary->'rows') = 'number' then (summary->>'rows')::int end from run) so_far,
    exists (select 1 from seo_audit_runs where workspace_id = $1 and status = 'done') read_once,
    exists (select 1 from j) typed)`;

const headFields = `'window', (select json_build_object('from', f, 'to', t, 'days', ${WINDOW_DAYS}, 'timezone', ${REPORT_TZ}) from win),
  'views', (select coalesce(sum(views), 0)::bigint from v),
  'typedViews', (select coalesce(sum(views), 0)::bigint from j where status in ('confirmed', 'estimated')),
  'counts', (select json_build_object('pages', count(*)::int,
      'confirmed', count(*) filter (where status = 'confirmed')::int, 'estimated', count(*) filter (where status = 'estimated')::int,
      'needs_you', count(*) filter (where status = 'needs_you')::int, 'not_sorted', count(*) filter (where status = 'not_sorted')::int) from j),
  'crawl', (select json_build_object(
      'state', case when reading then 'reading' when typed then 'done' when read_once then 'sorting' else 'never' end,
      'pagesSoFar', case when reading then coalesce(so_far, (select pages from typing)) end) from cr)`;

export const PAGE_TYPES_ROOM_SQL = `with ${viewsCtes},
${headCtes},
ty as (select type, count(*)::int pages, count(*) filter (where status = 'confirmed')::int confirmed,
    count(*) filter (where status = 'estimated')::int estimated, sum(views)::bigint visits
  from j where status in ('confirmed', 'estimated') and custom_id is null group by type),
tn as (select c type, count(*)::int n from j cross join unnest(j.candidates) c where j.status = 'needs_you' group by c),
top as (select distinct on (type) type, path_key, views from j where status in ('confirmed', 'estimated') and custom_id is null
   order by type, views desc, path_key),
cty as (select custom_id id, min(custom_name) name, min(type) parent, count(*)::int pages,
    count(*) filter (where status = 'confirmed')::int confirmed, sum(views)::bigint visits
  from j where custom_id is not null group by custom_id),
ctop as (select distinct on (custom_id) custom_id id, path_key, views from j where custom_id is not null order by custom_id, views desc, path_key),
ns as (select ${reasonOf('j')} reason, count(*)::int n, sum(views)::bigint visits from j where status = 'not_sorted' group by 1),
r as (
  select j.*, ${reasonOf('j')} reason from j
   where $2::text is not null
     and (($2::text = 'not_sorted' and j.status = 'not_sorted')
       or (j.type = $2::text and j.custom_id is null)
       or ($2::text like 'custom:%' and j.custom_id::text = substr($2::text, 8))
       or (j.status = 'needs_you' and $2::text = any(j.candidates))))
select json_build_object(
  ${headFields},
  'lane', (select coalesce(json_agg(json_build_object('path', path_key, 'url', url, 'visits', views, 'candidates', candidates,
      'facts', (select coalesce(jsonb_object_agg(c, facts->c), '{}'::jsonb) from unnest(candidates) c where facts ? c))
      order by views desc, path_key), '[]'::json)
    from (select * from j where status = 'needs_you' order by views desc, path_key limit ${LANE_LIMIT}) l),
  'laneVisited', (select count(*)::int from j where status = 'needs_you' and views > 0),
  'types', (select coalesce(json_agg(json_build_object('type', ty.type, 'pages', ty.pages, 'confirmed', ty.confirmed,
      'estimated', ty.estimated, 'needsYou', coalesce(tn.n, 0), 'visits', ty.visits,
      'top', json_build_object('path', top.path_key, 'visits', top.views))
      order by ty.visits desc, ty.pages desc, array_position(array[${TYPE_ORDER.map((t) => `'${t}'`).join(', ')}], ty.type)), '[]'::json)
    from ty left join tn on tn.type = ty.type left join top on top.type = ty.type),
  'customTypes', (select coalesce(json_agg(json_build_object('id', cty.id, 'name', cty.name, 'parent', cty.parent, 'pages', cty.pages,
      'confirmed', cty.confirmed, 'estimated', 0, 'needsYou', 0, 'visits', cty.visits,
      'top', json_build_object('path', ctop.path_key, 'visits', ctop.views))
      order by cty.visits desc, cty.pages desc, cty.name, cty.id), '[]'::json)
    from cty left join ctop on ctop.id = cty.id),
  'notSorted', (select json_build_object('pages', coalesce(sum(n), 0)::int, 'visits', coalesce(sum(visits), 0)::bigint,
      'reasons', coalesce(json_object_agg(reason, n order by reason) filter (where reason is not null), '{}'::json)) from ns),
  'rows', case when $2::text is null then null else (select coalesce(json_agg(jsonb_build_object(
      'path', path_key, 'url', url, 'status', status, 'type', type, 'visits', views,
      'facts', coalesce(facts->(case when status = 'not_sorted' then null when type is not null then type else $2::text end), '[]'::jsonb),
      'candidates', candidates, 'reason', reason, 'setBy', set_by, 'setByUser', set_by_user, 'setByLabel', set_by_label)
      -- PT24: only a page of the owner's own type carries customType.
      || case when custom_id is not null then jsonb_build_object('customType', jsonb_build_object('id', custom_id, 'name', custom_name))
         else '{}'::jsonb end
      order by views desc, path_key), '[]'::json)
    from (select * from r order by views desc, path_key limit ${ROWS_LIMIT}) x) end,
  'rowsTotal', case when $2::text is null then null else (select count(*)::int from r) end
) blob`;

// CVL-442 S9: the window's page views are counted only when the site has a Needs-you page at all. With none, n is
// [removed when published: a note that named a real site or a private business detail]
// rows, 17k key calls, ~1 s on every sidebar load) — are never read: the CASE never evaluates the InitPlans that scan v.
export const PAGE_TYPES_BADGE_SQL = `with ${viewsCtes},
n as (select t.path_key, v.views from page_types t join v on v.k = t.path_key
  where t.workspace_id = $1 and t.status = 'needs_you' and v.views > 0),
ny as (select exists (select 1 from page_types t where t.workspace_id = $1 and t.status = 'needs_you') any_page)
select json_build_object(
  'needsYou', case when (select any_page from ny) then (select count(*)::int from n) else 0 end,
  'paths', case when (select any_page from ny) then (select coalesce(json_agg(path_key order by views desc, path_key), '[]'::json)
    from (select * from n order by views desc, path_key limit ${BADGE_PATHS}) x) else '[]'::json end,
  'days', ${WINDOW_DAYS}
) blob`;

// ── PT11: Paths grouped by page type ────────────────────────────────────────

/** At most this many tracked addresses carry their page type to the Paths rows (Paths lists 200). */
export const PATH_TYPES_LIMIT = 500;
/** The longest window /page-types-report reads, as /page-flow (page-flow-sql.mjs PAGE_FLOW_MAX_DAYS). */
export const REPORT_MAX_DAYS = 366;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/* [removed when published: a note that named a real site or a private business detail] */
export function reportWindow(url) {
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to') ?? from;
  if (!DATE_RE.test(from ?? '') || !DATE_RE.test(to ?? '')) throw new Error('bad dates');
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
  if (!(days >= 1 && days <= REPORT_MAX_DAYS)) throw new Error('bad window');
  return [from, to];
}

/**
 * CTEs `b (f_at, end_at)`, `es` and `ek (k, sessions, conversions)`: visits that STARTED on each path
 * key over the report days [from, to] (date expressions), and how many of them converted — the daily
 * rollup (rollup_session_hour grain 'entry', K4) up to its last complete day, the raw sessions after it; own
 * visits never count. ENTRY conversions (ARCHITECTURE R8). Needs `st`.
 */
const entryOver = (from, to) => `b as (select ${reportDayStart(from)} f_at, ${reportDayStart(`${to} + 1`)} end_at),
es as (
  select path, sessions n, conversions c from rollup_session_hour
   where workspace_id = $1 and grain = 'entry' and (select sthru from st) is not null
     and hour >= ${dayHour(from)} and hour < least(${dayHour(`${to} + 1`)}, ${sthruHour('(select sthru from st)')})
  union all
  select entry_path, 1, converted::int from sessions
   where workspace_id = $1 and not is_internal and is_visit and not likely_bot
     and started_at >= case when (select sthru from st) is null then (select f_at from b)
       else greatest((select f_at from b), ${dayStart('(select sthru from st) + 1')}) end
     and started_at < (select end_at from b)),
ek as materialized (
  select public.cvl_page_path_key(path) k, sum(n)::bigint sessions, sum(c)::bigint conversions
    from (select path, sum(n) n, sum(c) c from es where path is not null and path <> '' group by 1) by_path
   group by 1)`;

/**
 * CVL-388 R-S5-09, THE ADDRESS FALLBACK: CTE `shop (on_shopify)` — the site is on Shopify when any stored page was
 * typed by Shopify's own conventions (platform_certain, as packages/db/src/page-types/site-type.ts reads it) — and
 * the type a key's address alone says (cvl_page_type_by_url, 0421; the twin of address-type.ts addressType) for a
 * key with no store row or a Not sorted yet one; null otherwise, and null when the address says nothing (the page
 * stays Not sorted yet). Read here only, for the report's groups and Paths' labels: never stored, never trusted
 * (top products, the type gate, funnels and VISITED_UNSORTED_SQL do not read it).
 */
export const shopCte = `shop as (select coalesce(bool_or(platform_certain), false) on_shopify from page_types where workspace_id = $1)`;
export const addressOf = (alias, key) => `case when ${alias}.path_key is null or ${alias}.status = 'not_sorted'
    then public.cvl_page_type_by_url(${key}, (select on_shopify from shop)) end`;

const groupOf = (alias) => `case when ${alias}.status in ('confirmed', 'estimated') then coalesce('custom:' || ct.id::text, ${alias}.type)
    when ${alias}.status = 'needs_you' then 'needs_you' else 'not_sorted' end`;

/**
 * [removed when published: a note that named a real site or a private business detail]
 *
 * PER GROUP — each type the Confirmed and Estimated pages are shown as (a lone second reading is
 * already Estimated in the store, owner ruling PT-Q5), then Needs you, then Not sorted yet, which
 * includes every visited address with no store row ("seen in visits only"). A type of the owner's own
 * (PT24) is a group of its own, `custom:<id>`, named in `customType` with its parent; its pages are not
 * in the parent's group, so the groups still partition the site:
 *   pageviews    page views of the group's pages: the daily rollup (grain 'path') + raw after it;
 *   sessions     visits that STARTED on one of the group's pages (rollup_session_hour grain 'entry'
 *                up to its last complete day + the raw sessions after it), and
 *   conversions  how many of those visits converted — ENTRY conversions (ARCHITECTURE R8): the rollups
 *                hold no conversion per page viewed, so a type is credited with the visits it began.
 * Every figure's denominator is `totals`, the same figure for the whole site over the same days; the
 * groups partition the site's path keys, so they add up to it exactly. A visit with no page to start
 * on (no entry path) is in no group and no total.
 *
 * The group is read at READ time from the store (F-Q2b): correct a page's type and its past visits
 * move with it on the next read. Tracked and crawled addresses meet on cvl_page_path_key (0311), the
 * one normaliser (query strings, `?variant=`, case, trailing slashes).
 *
 * `pathTypes` names the type and status of the most viewed tracked addresses, under their own spelling,
 * for the Paths rows.
 *
 * CVL-388 R-S5-09: a key with no store row, or a Not sorted yet one, whose address alone says its type (addressOf)
 * is in that type's group as Estimated (`fromAddress` counts them per group) and its Paths label carries
 * `fromAddress: true` ("Estimated from its address"). `coverage` stays the room's headline: stored types only. `coverage` is the room's headline (headCtes/headFields: the room's fixed 30 days,
 * not the picked dates) and its split by status; the four add up to its `views`.
 */
export const PAGE_TYPES_REPORT_SQL = `with ${viewsCtes},
${headCtes},
${viewsOver('rv', '$2::date', '$3::date')},
${entryOver('$2::date', '$3::date')},
keys as materialized (
  select coalesce(rv.k, ek.k) k, coalesce(rv.views, 0)::bigint pageviews,
         coalesce(ek.sessions, 0)::bigint sessions, coalesce(ek.conversions, 0)::bigint conversions
    from rv full join ek on ek.k = rv.k),
${shopCte},
kt0 as (
  select keys.*, t.status, ${groupOf('t')} grp,
         (t.path_key is null or t.not_sorted_reason = 'seen_in_visits_only') seen_only, ${addressOf('t', 'keys.k')} addr
    from keys left join page_types t on t.workspace_id = $1 and t.path_key = keys.k ${CUSTOM_TYPE_JOIN}),
kt as (
  select k, pageviews, sessions, conversions, case when addr is not null then 'estimated' else status end status,
         coalesce(addr, grp) grp, seen_only and addr is null seen_only, addr is not null from_address
    from kt0),
g as (
  select grp, count(*)::int pages, count(*) filter (where status = 'confirmed')::int confirmed,
         count(*) filter (where status = 'estimated')::int estimated, count(*) filter (where seen_only)::int seen,
         count(*) filter (where from_address)::int from_address,
         sum(pageviews)::bigint pageviews, sum(sessions)::bigint sessions, sum(conversions)::bigint conversions
    from kt group by grp),
pt as (
  select p.path, coalesce(a.addr, t.type) type, case when a.addr is not null then 'estimated' else coalesce(t.status, 'not_sorted') end status,
         ct.name custom, a.addr is not null from_address
    from (select * from rv_p order by n desc, path limit ${PATH_TYPES_LIMIT}) p
    left join page_types t on t.workspace_id = $1 and t.path_key = p.k ${CUSTOM_TYPE_JOIN}
    cross join lateral (select ${addressOf('t', 'p.k')} addr) a),
sv as (select coalesce(sum(views) filter (where status = 'confirmed'), 0)::bigint confirmed,
    coalesce(sum(views) filter (where status = 'estimated'), 0)::bigint estimated,
    coalesce(sum(views) filter (where status = 'needs_you'), 0)::bigint needs_you from j)
select json_build_object(
  'window', json_build_object('from', $2::date, 'to', $3::date, 'timezone', ${REPORT_TZ}),
  'totals', (select json_build_object('pageviews', coalesce(sum(pageviews), 0)::bigint,
      'sessions', coalesce(sum(sessions), 0)::bigint, 'conversions', coalesce(sum(conversions), 0)::bigint) from keys),
  'groups', (select coalesce(json_agg(jsonb_build_object('group', grp, 'pages', pages, 'confirmed', confirmed,
      'estimated', estimated, 'seenInVisitsOnly', seen, 'fromAddress', from_address, 'pageviews', pageviews, 'sessions', sessions, 'conversions', conversions)
      -- PT24: only a group of the owner's own type carries customType (every other group is as before).
      || coalesce((select jsonb_build_object('customType', jsonb_build_object('id', c.id, 'name', c.name, 'parent', c.parent))
                     from page_type_custom c where c.workspace_id = $1 and grp like 'custom:%' and c.id::text = substr(grp, 8)), '{}'::jsonb)
      order by case grp when 'needs_you' then 1 when 'not_sorted' then 2 else 0 end, pageviews desc, sessions desc,
        array_position(array[${TYPE_ORDER.map((t) => `'${t}'`).join(', ')}], grp)), '[]'::json) from g),
  'pathTypes', (select coalesce(json_object_agg(path, jsonb_build_object('type', type, 'status', status)
      || case when custom is not null then jsonb_build_object('custom', custom) else '{}'::jsonb end
      || case when from_address then jsonb_build_object('fromAddress', true) else '{}'::jsonb end), '{}'::json) from pt),
  'coverage', json_build_object(
    ${headFields},
    'byStatus', (select json_build_object('confirmed', confirmed, 'estimated', estimated, 'needs_you', needs_you,
      'not_sorted', (select coalesce(sum(views), 0)::bigint from v) - confirmed - estimated - needs_you) from sv))
) blob`;

// ── PT11: the visited addresses no crawl has read ───────────────────────────

/**
 * The page-types job's list (packages/db/src/page-types/visited-crawl.ts) — $1 workspace, $2 how many,
 * $3 the days an address is not asked for again. Addresses visitors reached over the room's 30 days
 * whose path key has NO store row (Not sorted yet, seen in visits only), most viewed first, not asked
 * for in the last $3 days. Never a checkout (the crawler cannot open one: PT8's behind_checkout), an
 * /api/ address (not a page) or a site search (/search: Shopify's robots.txt refuses it). Only the PATH KEY leaves: the job builds each address from it on the
 * site's own origin, never from a spelling a visitor sent (which may name another host).
 */
export const VISITED_UNSORTED_SQL = `with ${viewsCtes},
top as (
  select v.k, v.views from v
   where length(v.k) <= 1024 and v.k !~ '(^|/)checkouts?(/|$)' and v.k !~ '^/api(/|$)'
     -- CVL-388 R-S5-08: never a site search (/search, /ar/search/…): Shopify's robots.txt refuses it to every crawler.
     and v.k !~ '^/([a-z]{2}([-_][a-z0-9]{2,4})?/)?search(/|$)'
     -- Only keys the job can send (visited-crawl.ts onSite): a path, no '//', no backslash, no control
     -- character — so a spelling that could never be sent never takes an ordinary address's place.
     and v.k like '/%' and v.k not like '//%' and position(chr(92) in v.k) = 0 and v.k !~ '[[:cntrl:]]'
     and not exists (select 1 from page_types t where t.workspace_id = $1 and t.path_key = v.k)
     and not exists (select 1 from page_type_crawl_asks a where a.workspace_id = $1 and a.path_key = v.k
                       and a.asked_at > now() - make_interval(days => $3::int))
   order by v.views desc, v.k limit $2::int)
select top.k path_key, top.views::int views from top order by top.views desc, top.k`;

// ── PT12: top products and top category pages ───────────────────────────────

/** `?kind=` → the page type it ranks. */
export const TOP_KINDS = { product: 'product', category: 'category_listing' };
/** The list names at most this many products (or category pages); `groupsTotal` is always whole. */
export const TOP_LIMIT = 200;

/**
 * server.mjs `extra` for /top-products: [type, from, to]. `kind` is product or category; the dates are
 * [removed when published: a note that named a real site or a private business detail]
 * (1 to REPORT_MAX_DAYS days). Anything else is a 400.
 */
export function topProductsParams(url) {
  const kind = url.searchParams.get('kind') ?? '';
  if (!Object.hasOwn(TOP_KINDS, kind)) throw new Error('bad kind');
  const dated = url.searchParams.has('from') || url.searchParams.has('to');
  return [TOP_KINDS[kind], ...(dated ? reportWindow(url) : [null, null])];
}

/**
 * The address a product or category page is ranked under: packages/db/src/page-types/top-products.ts
 * productGroupKey, in SQL (top-products-sql.test.ts holds the two equal). A locale's copy (/ar/…) and
 * Shopify's /collections/<c>/products/<p> are the page they repeat; a hash-router key is its own.
 */
export const groupKeySql = (k) => `(case when strpos(${k}, '#') > 0 then ${k} else regexp_replace(regexp_replace(${k},
    '^/(?:${LOCALE_LANGUAGES.join('|')})(?:[-_](?:[a-z]{2}|[a-z]{4}))?(/.+)$', '\\1'), '^/collections/[^/]+(/products/[^/]+)$', '\\1') end)`;

/**
 * The languages a first segment may name to be a locale's copy: top-products.ts LOCALE_LANGUAGES (PT9's
 * ISO 639-1 list), the same words; top-products-sql.test.ts holds the two equal.
 */
export const LOCALE_LANGUAGES = [
  'ar', 'en', 'fr', 'de', 'es', 'it', 'pt', 'nl', 'ru', 'tr', 'fa', 'ur', 'hi', 'bn', 'he', 'zh', 'ja', 'ko', 'id', 'ms',
  'th', 'vi', 'tl', 'sv', 'no', 'nb', 'da', 'fi', 'pl', 'cs', 'sk', 'hu', 'ro', 'bg', 'el', 'uk', 'sr', 'hr', 'sl', 'lt',
  'lv', 'et', 'ca', 'ta', 'ml', 'te', 'sw',
];

/**
 * packages/db/src/page-types/trust.ts trustedType, in SQL, over a row alias with status, type and
 * platform_certain: the type a reader may act on, or null. top-products-sql.test.ts holds the two equal
 * over every status × platform_certain × type.
 */
export const trustedSql = (a) => `(case when ${a}.status = 'confirmed' or (${a}.status = 'estimated' and ${a}.platform_certain is true)
    then ${a}.type end)`;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * days (null, null: the last 30).
 *
 * ONLY TRUSTED PAGES ARE RANKED (packages/db/src/page-types/trust.ts trustedType, owner ruling F-Q8):
 * Confirmed, or Estimated by the platform's own convention. platform_certain is read here for that gate
 * (trustedSql) and never leaves. The pages that would be this type but are not trusted are counted apart
 * in `notCounted`: `needsYou`, the Needs-you pages with this type as one of their two (F-Q9: "N pages not
 * counted — sort them", into the lane), and `estimated`, the Estimated pages without a platform convention
 * (confirmed in the type's own table, where they are listed, each marked: `estimatedPaths`). Only those
 * two statuses are ever counted: a Not sorted page has no type to be left out of.
 *
 * PER PRODUCT (groupKeySql: its addresses added up; each address also listed with its own figures):
 *   identity     the page's schema.org Product markup (page_types.identity, 0320): the canonical
 *                address's, else the most viewed address's that has one; null → the list shows the address.
 *                Products only: a category page's markup (a featured product) never names its row. Each
 *                address carries its own, so a copy in another currency shows its own price;
 *   pageviews    the daily rollup (grain 'path') + the raw page views after it (viewsOver);
 *   addToCarts   VISITS with an add_to_cart on the product's pages (a visit the pixel could not stitch
 *                counts once by itself), read from the raw events of the window through the
 *                (workspace, event, received) index — no rollup holds them by page. A visit that added on
 *                two addresses of one product counts once for it. Null — never 0 — when the site had sent
 *                no add_to_cart before the window ended (`addToCart.tracked` false; your own visits prove
 *                nothing). The read is bounded on both sides of the index: received from the window's start
 *                to a day after its end, so a late pixel beacon still counts and the scan never runs to now;
 *   sessions     visits that STARTED on its pages, and
 *   conversions  how many of those converted (entryOver; ARCHITECTURE R8).
 * Denominators: `totals`, the site's own figures over the same days (page views, visits with a page to
 * start on, their conversions, visits that added to cart); conversions are over the row's own sessions.
 */
export const TOP_PRODUCTS_SQL = `with w as (select coalesce($3::date, (now() at time zone ${REPORT_TZ})::date - ${WINDOW_DAYS - 1}) f,
    coalesce($4::date, (now() at time zone ${REPORT_TZ})::date) t),
${stateCte},
${viewsOver('rv', '(select f from w)', '(select t from w)')},
${entryOver('(select f from w)', '(select t from w)')},
first_atc as (select received_at from events_v2 where workspace_id = $1 and event_key = 'add_to_cart' and not is_internal
   order by received_at limit 1),
trk as (select coalesce((select received_at from first_atc) < (select end_at from b), false) tracked),
atc_e as materialized (
  select public.cvl_page_path_key(path) k, coalesce('s:' || session_id, 'e:' || event_id::text) v
    from events_v2
   where workspace_id = $1 and event_key = 'add_to_cart' and not is_internal and path is not null and path <> ''
     and received_at >= (select f_at from b) - interval '5 minutes' and received_at < (select end_at from b) + interval '1 day'
     and occurred_at >= (select f_at from b) and occurred_at < (select end_at from b)),
pt as materialized (
  select t.path_key, t.url, t.status, case when $2::text = 'product' then t.identity end identity, ${groupKeySql('t.path_key')} g,
         coalesce(${trustedSql('t')} = $2::text, false) counted
    from page_types t
   where t.workspace_id = $1 and (t.type = $2::text or (t.status = 'needs_you' and $2::text = any(t.candidates)))),
inc as materialized (
  select pt.path_key, pt.url, pt.identity, pt.g, coalesce(rv.views, 0)::bigint pageviews,
         coalesce(ek.sessions, 0)::bigint sessions, coalesce(ek.conversions, 0)::bigint conversions
    from pt left join rv on rv.k = pt.path_key left join ek on ek.k = pt.path_key
   where pt.counted),
atc_k as (select k, count(distinct v)::bigint n from atc_e group by k),
atc_g as (select i.g, count(distinct a.v)::bigint n from inc i join atc_e a on a.k = i.path_key group by i.g),
grp as (select g, sum(pageviews)::bigint pageviews, sum(sessions)::bigint sessions, sum(conversions)::bigint conversions from inc group by g),
ranked as (
  select grp.*, coalesce(atc_g.n, 0)::bigint atc from grp left join atc_g on atc_g.g = grp.g
   order by grp.pageviews desc, atc desc, grp.sessions desc, grp.g limit ${TOP_LIMIT}),
idn as (
  select distinct on (g) g, identity from inc where identity is not null
   order by g, (path_key = g) desc, pageviews desc, path_key)
select json_build_object(
  'kind', case when $2::text = 'product' then 'product' else 'category' end,
  'window', (select json_build_object('from', f, 'to', t, 'timezone', ${REPORT_TZ}) from w),
  'totals', json_build_object(
    'pageviews', (select coalesce(sum(views), 0)::bigint from rv),
    'sessions', (select coalesce(sum(sessions), 0)::bigint from ek),
    'conversions', (select coalesce(sum(conversions), 0)::bigint from ek),
    'addToCarts', case when (select tracked from trk) then (select count(distinct v)::bigint from atc_e) end),
  'addToCart', json_build_object('tracked', (select tracked from trk),
    'since', case when (select tracked from trk) then (select (received_at at time zone ${REPORT_TZ})::date from first_atc) end),
  'groups', (select coalesce(json_agg(json_build_object(
      'key', r.g, 'identity', idn.identity, 'pageviews', r.pageviews,
      'addToCarts', case when (select tracked from trk) then r.atc end, 'sessions', r.sessions, 'conversions', r.conversions,
      'pages', (select json_agg(json_build_object('path', i.path_key, 'url', i.url, 'identity', i.identity, 'pageviews', i.pageviews,
          'addToCarts', case when (select tracked from trk) then coalesce(ak.n, 0) end, 'sessions', i.sessions, 'conversions', i.conversions)
          order by i.pageviews desc, i.path_key)
        from inc i left join atc_k ak on ak.k = i.path_key where i.g = r.g))
      order by r.pageviews desc, r.atc desc, r.sessions desc, r.g), '[]'::json)
    from ranked r left join idn on idn.g = r.g),
  'groupsTotal', (select count(*)::int from grp),
  'pages', (select count(*)::int from inc),
  'notCounted', json_build_object(
    'needsYou', (select count(*)::int from pt where not pt.counted and pt.status = 'needs_you'),
    'estimated', (select count(*)::int from pt where not pt.counted and pt.status = 'estimated')),
  -- The type table marks these rows: Estimated, this type, not counted (alphabetical; at most ROWS_LIMIT).
  'estimatedPaths', (select coalesce(json_agg(path_key order by path_key), '[]'::json)
    from (select path_key from pt where not pt.counted and pt.status = 'estimated' order by path_key limit ${ROWS_LIMIT}) x)
) blob`;
