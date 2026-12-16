// GET /pages — Traffic › Pages (CVL-388 S15b): every page's views, how many visits ended there (and how many of those
// without a result), how many started there (and got a result), against the leave rate of the page's own type; and the
// pages losing the most visits. $1 workspace, $2/$3 the report days (inclusive), as /paths.
//
// A PAGE'S LEAVE RATE is the visits that ended on it over its views. Its NORM is the same rate over every page of its
// type in the range (page_types by cvl_page_path_key; a page with no confirmed or estimated type is held to the site's
// rate, and so is the only page of its type, never held to itself (live 10-27: "35.4% vs 35.4% on home pages"); CVL-521 (a): a page of the owner's own type, to that type's pages when there are CUSTOM_NORM_MIN of them). LOSING VISITS: the visits that ended on the page WITHOUT a result, above what its norm expects
// (expected = views × the norm's no-result leave rate). Ranked by that excess; shown only when at least
// LOSING_MIN_EXPECTED were expected, so a handful of views is never called a loss. CVL-395 (app-04): a page losing as a
// FIRST page is in the same list (kind 'entry'): results expected = entries × the norm's results per entry.
// ponytail: one rule on every site type — a visit that left after its result (a thank-you page) is never a loss, which
// is the lead-gen ranking the spec asks for and harmless on a shop. Per-site-type ranking if the owner asks for one.
//
// The raw read (PAGES_SQL) reads the range's page views and visits; its twin (pagesRollupSql) reads the hourly
// rollups — views from `path`, exits and entries from rollup_session_hour — plus the tail the rollups do not hold yet,
// as /paths does. Both end in PAGES_TAIL, so the parity gate compares the same fields.
import { COUNTED_FORM_SIGS, FORM_EVENT_KEYS_SQL, formHoldsSig } from './form-purpose-sql.mjs';
import { LOST_PAGEVIEW, lostViews } from './lost-views-sql.mjs';
import { addressOf, shopCte } from './page-types-sql.mjs';
import { READ_DAY_BUCKET, dayHour, dayStart, hourDay, hoursOf, moveDeltaCtes, readDayStart, stateCte, sthruHour } from './rollup-core-sql.mjs';
import { notLocalFile } from './summary-sql.mjs';

export const LOSING_MIN_EXPECTED = 5;
export const PAGES_LIMIT = 200;
export const LOSING_LIMIT = 5;
/** CVL-521 (a): the fewest pages, and page views, an owner's own type needs to be its pages' norm; fewer are held to
 *  the parent type, so one busy page is never most of its own yardstick on a thin group. */
export const CUSTOM_NORM_MIN = 3;
export const CUSTOM_NORM_MIN_VIEWS = 100;
/** Page detail: the top moves out of and into the page. */
export const DETAIL_MOVES = 3;

const VISIT = 'not is_internal and is_visit and not likely_bot';
const typeOf = `case when t.status in ('confirmed', 'estimated') then t.type end`;

// v (path, views), x (path, exits, lost), e (path, entries, results) → each page against its norm.
// [removed when published: a note that named a real site or a private business detail]
// CVL-405: a page's type as Journeys named it (page-types-sql.mjs, its rules, not a copy): the stored type, the owner's
// own type by name (R-S5-08), and for a page no one typed, what its address says, marked fromAddress (R-S5-09).
const RANKED = `,
pt as materialized (select path_key, status, type, custom_type_id from page_types where workspace_id = $1),
${shopCte},
pg as materialized (select v.path, v.views, coalesce(x.exits, 0) exits, coalesce(x.lost, 0) lost,
    coalesce(e.entries, 0) entries, coalesce(e.results, 0) results, coalesce(a.addr, ${typeOf}) type,
    ct.id cid, ct.name custom, a.addr is not null from_address
  from v left join x on x.path = v.path left join e on e.path = v.path
  left join pt t on t.path_key = public.cvl_page_path_key(v.path)
  left join page_type_custom ct on ct.workspace_id = $1 and ct.id = t.custom_type_id and ct.retired_at is null
  cross join lateral (select ${addressOf('t', 'public.cvl_page_path_key(v.path)')} addr) a
  where ${notLocalFile('v.path')}),
site as (select sum(views) views, sum(exits) exits, sum(lost) lost, sum(entries) entries, sum(results) results from pg),
norm as (select type, sum(views) views, sum(exits) exits, sum(lost) lost, sum(entries) entries, sum(results) results
  from pg where type is not null group by 1 having count(*) >= 2),
custom_norm as (select cid, sum(views) views, sum(exits) exits, sum(lost) lost, sum(entries) entries, sum(results) results
  from pg where cid is not null group by 1 having count(*) >= ${CUSTOM_NORM_MIN} and sum(views) >= ${CUSTOM_NORM_MIN_VIEWS}),
ranked as (select pg.*, coalesce(c.views, n.views, s.views) nviews, coalesce(c.exits, n.exits, s.exits) nexits,
    coalesce(c.lost, n.lost, s.lost) nlost, coalesce(c.entries, n.entries, s.entries) nentries,
    coalesce(c.results, n.results, s.results) nresults,
    case when c.cid is not null then 'custom' when n.type is null then 'site' else 'type' end norm_kind,
    pg.views * coalesce(c.lost, n.lost, s.lost)::numeric / nullif(coalesce(c.views, n.views, s.views), 0) expected,
    pg.entries * coalesce(c.results, n.results, s.results)::numeric / nullif(coalesce(c.entries, n.entries, s.entries), 0) first_expected
  from pg cross join site s left join norm n on n.type = pg.type left join custom_norm c on c.cid = pg.cid)`;

const pageJson = (r) => `(jsonb_build_object('path', ${r}.path, 'type', ${r}.type, 'views', ${r}.views, 'exits', ${r}.exits,
      'lost', ${r}.lost, 'entries', ${r}.entries, 'results', ${r}.results, 'normKind', ${r}.norm_kind, 'normViews', ${r}.nviews,
      'normExits', ${r}.nexits, 'normLost', ${r}.nlost, 'normEntries', ${r}.nentries, 'normResults', ${r}.nresults)
      || case when ${r}.custom is not null then jsonb_build_object('custom', ${r}.custom) else '{}'::jsonb end
      || case when ${r}.from_address then jsonb_build_object('fromAddress', true) else '{}'::jsonb end)`;

const PAGES_SELECT = `
select json_build_object(
  'totals', (select json_build_object('views', coalesce(views, 0), 'exits', coalesce(exits, 0), 'lost', coalesce(lost, 0)) from site),
  'pages', (select coalesce(json_agg(${pageJson('p')} order by views desc, path), '[]'::json)
    from (select * from ranked order by views desc, path limit ${PAGES_LIMIT}) p),
  -- CVL-395: a page losing as a FIRST page (kind 'entry'): its visits reached fewer results than its norm's rate per
  -- entry expects, at least LOSING_MIN_EXPECTED expected; ranked with the leave rows by the visits at stake.
  'losing', (select coalesce(json_agg(l.row order by l.gap desc, l.path, l.entry), '[]'::json) from (
    select * from (
      select r.path, false entry, r.lost - r.expected gap, ${pageJson('r')}::jsonb || jsonb_build_object('expected', round(r.expected, 1),
          'excess', round(r.lost - r.expected, 1)) row
        from ranked r where r.expected >= ${LOSING_MIN_EXPECTED} and r.lost > r.expected
      union all
      select r.path, true, r.first_expected - r.results, ${pageJson('r')}::jsonb || jsonb_build_object('kind', 'entry',
          'expected', round(r.first_expected, 1), 'excess', round(r.first_expected - r.results, 1))
        from ranked r where r.first_expected >= ${LOSING_MIN_EXPECTED} and r.results < r.first_expected) u
    order by gap desc, path, entry limit ${LOSING_LIMIT}) l),
  -- #1971 review: a page judged a first-page loss is judged, never also "too few". A page with no first-page rate
  -- (its norm's entries are 0: a cart, a checkout) is not judged on it, so null is false (r1 review).
  'tooFew', (select count(*)::int from ranked where (expected < ${LOSING_MIN_EXPECTED} or expected is null)
    and not coalesce(first_expected >= ${LOSING_MIN_EXPECTED} and results < first_expected, false))
) blob`;

// moves (path, next_path, n): every page-to-page move of the range ($4 the page).
const DETAIL_SELECT = `
select json_build_object(
  'path', $4::text,
  'page', (select ${pageJson('r')} from ranked r where r.path = $4),
  'site', (select json_build_object('views', coalesce(views, 0), 'exits', coalesce(exits, 0), 'lost', coalesce(lost, 0)) from site),
  'next', (select coalesce(json_agg(json_build_object('path', next_path, 'n', n) order by n desc, next_path), '[]'::json)
    from (select next_path, n from moves where path = $4 order by n desc, next_path limit ${DETAIL_MOVES}) o),
  'movesOut', (select coalesce(sum(n), 0)::int from moves where path = $4),
  'prev', (select coalesce(json_agg(json_build_object('path', path, 'n', n) order by n desc, path), '[]'::json)
    from (select path, n from moves where next_path = $4 order by n desc, path limit ${DETAIL_MOVES}) i),
  'movesIn', (select coalesce(sum(n), 0)::int from moves where next_path = $4),
  -- CVL-405 + owner Q21 (grill 10-17): the forms on this page, moved here from Traffic's "What people did" and counted by
  -- its rule (form-purpose-sql.mjs: a form named Contact, Lead or Sign-up), in visits: started, sent, left unsent. Read
  -- raw by both the read and its rollup twin (no grain keeps forms by page; form events are few, found by event key).
  'forms', (select coalesce(json_agg(json_build_object('purpose', purpose, 'started', started, 'sent', sent, 'leftUnsent', left_unsent)
      order by started desc, sent desc, purpose), '[]'::json) from (
    select fp.purpose, count(*) filter (where f.started)::int started, count(*) filter (where f.sent)::int sent,
      count(*) filter (where f.left_unsent)::int left_unsent
    from (select e.properties->>'form_sig' sig, coalesce(e.session_id, e.event_id::text) person,
        bool_or(e.event_key = 'form_start') started, bool_or(e.event_key = 'form_submit') sent, bool_or(e.event_key = 'form_abandon') left_unsent
      from events_v2 e where e.workspace_id = $1 and not e.is_internal and e.event_key in ${FORM_EVENT_KEYS_SQL}
        and e.properties->>'form_sig' in ${COUNTED_FORM_SIGS}
        and e.occurred_at >= (select f_at from b) and e.occurred_at < (select end_at from b)
        and e.received_at >= (select f_at from b) - interval '5 minutes'
      group by 1, 2
      -- [removed when published: a note that named a real site or a private business detail]
      -- /contact, left from /), so a visit's form is placed by its first start, else its first event.
      having (array_agg(e.path order by e.event_key <> 'form_start', e.occurred_at))[1] = $4) f
    join form_purposes fp on fp.workspace_id = $1 and ${formHoldsSig('fp', 'f.sig')}
    group by fp.purpose) g)
) blob`;

const window = `b as (select ${readDayStart('$2::date')} f_at, ${readDayStart('$3::date + 1')} end_at)`;

// v: page views, and a lost-pageview visit's landing (lost-views-sql.mjs), taken from `sess`.
const RAW_BASE = `with ${window},
sess as materialized (select entry_path, exit_path, converted, had_pageview from sessions
  where workspace_id = $1 and ${VISIT} and started_at >= (select f_at from b) and started_at < (select end_at from b)),
v as (select path, count(*)::bigint views from (
    select path from events_v2
    where workspace_id = $1 and not is_internal and event_key = 'pageview'
      and occurred_at >= (select f_at from b) and occurred_at < (select end_at from b)
      and received_at >= (select f_at from b) - interval '5 minutes'
    union all select entry_path from sess where ${LOST_PAGEVIEW}) z
  where path is not null and path <> '' group by 1),
x as (select exit_path path, count(*)::bigint exits, count(*) filter (where not converted)::bigint lost from sess
  where exit_path is not null group by 1),
e as (select entry_path path, count(*)::bigint entries, count(*) filter (where converted)::bigint results from sess
  where entry_path is not null group by 1)${RANKED}`;

/** The raw read: the range's page views and the visits that started in it. $1 ws, $2/$3 days. */
export const PAGES_SQL = RAW_BASE + PAGES_SELECT;

/** Page detail, raw: $4 the page. Its moves are /paths' in-window lead() over the range's page views. */
export const PAGE_DETAIL_SQL = `${RAW_BASE},
pv as (select path, lead(path) over (partition by session_id order by occurred_at, event_id) next_path
  from events_v2 where workspace_id = $1 and not is_internal and event_key = 'pageview'
    and occurred_at >= (select f_at from b) and occurred_at < (select end_at from b)
    and received_at >= (select f_at from b) - interval '5 minutes'),
moves as (select path, next_path, count(*)::int n from pv where next_path is not null and next_path <> path
  and (path = $4 or next_path = $4) group by 1, 2)${DETAIL_SELECT}`;

/** The rollup base; `w`/`sthru` the marks' parameter numbers in the 'params' form. */
const rollBase = (form, w, sthru) => `with ${stateCte(form, { w, sthru })}, ${window},
v as (select path, sum(n)::bigint views from (
    select k1 path, m n from rollup_hour where workspace_id = $1 and grain = 'path' and m > 0 and ${hoursOf('$2::date', '$3::date')}
    union all select path, 1 from events_v2 where workspace_id = $1 and not is_internal and event_key = 'pageview'
      and received_at > (select w from st) and occurred_at >= (select f_at from b) and occurred_at < (select end_at from b)
    union all ${lostViews('(select f_at from b)', '(select end_at from b)')}) z
  where path is not null and path <> '' group by 1 having sum(n) > 0),
rs as materialized (select grain, path, sessions, conversions from rollup_session_hour
  where workspace_id = $1 and grain in ('entry', 'exit')
    and hour >= ${dayHour('$2::date')} and hour < least(${dayHour('$3::date + 1')}, ${sthruHour('(select sthru from st)')})),
sess as materialized (select entry_path, exit_path, converted from sessions
  where workspace_id = $1 and ${VISIT}
    and started_at >= greatest((select f_at from b), ${dayStart('(select sthru from st) + 1')})
    and started_at < (select end_at from b)),
x as (select path, sum(n)::bigint exits, sum(n - c)::bigint lost from (
    select path, sessions n, conversions c from rs where grain = 'exit'
    union all select exit_path, 1, converted::int from sess) z where path is not null group by 1),
e as (select path, sum(n)::bigint entries, sum(c)::bigint results from (
    select path, sessions n, conversions c from rs where grain = 'entry'
    union all select entry_path, 1, converted::int from sess) z where path is not null group by 1)${RANKED}`;

/** The rollup twin. 'params' form: $4 = events_wm, $5 = sessions_through (rollup-read.mjs marks). */
export const pagesRollupSql = (form) => rollBase(form, '$4', '$5') + PAGES_SELECT;
export const PAGES_ROLLUP_SQL = pagesRollupSql('params');

/**
 * Page detail from the rollups: $4 the page; 'params' form $5 = events_wm, $6 = sessions_through. Moves are /paths'
 * twin's: the `move` grain (a move kept when its TO day is in the range) plus the tail's change to its visits' moves.
 */
export const pageDetailRollupSql = (form) => `${rollBase(form, '$5', '$6')},
r as materialized (select ${hourDay('hour')} as day, k1, k2,
    (${hourDay("hour + k3::int * interval '1 hour'")} - ${hourDay('hour')}) span, n
  from rollup_hour where workspace_id = $1 and grain = 'move' and (k1 = $4 or k2 = $4) and ${hoursOf('$2::date', '$3::date')}),
${moveDeltaCtes('mx', '(select w from st)', `'infinity'::timestamptz`, READ_DAY_BUCKET, { sinceSessionStart: true })},
moves as (select path, next_path, sum(n)::int n from (
    select k1 path, k2 next_path, n from r where day + span <= $3::date
    union all select path, nxt, n from mx where d between $2::date and $3::date and d + span <= $3::date
      and (path = $4 or nxt = $4)) z
  group by 1, 2 having sum(n) > 0)${DETAIL_SELECT}`;
export const PAGE_DETAIL_ROLLUP_SQL = pageDetailRollupSql('params');
