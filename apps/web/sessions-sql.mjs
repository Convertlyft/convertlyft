// THE SESSIONS LIST (/sessions) AND THE HEADER SEARCH'S VISIT LOOKUP
// (/session-search). Fix batch m3–4, PR8; split out of explore-sql.mjs.
//
// /sessions used to return the newest 200 visits of the range, and the page
// [removed when published: a note that named a real site or a private business detail]
// was 13.5 hours of one day, and "Converted" said nothing matched while a
// converted visit sat outside the slice. It is now keyset-paged: SESSIONS_PAGE
// rows at a time in a stable (sort column, session_id) order, every filter a
// WHERE across the whole range, and the range's own counts on the first page.
//
// [removed when published: a note that named a real site or a private business detail]
// `(started_at at time zone <zone>)::date between $2 and $3` could not use
// idx_sessions_ws_started (workspace_id, started_at desc), so every cache miss
// sequentially scanned the whole multi-tenant table. Now the index reads only
// the range, and the default newest-first page stops after SESSIONS_PAGE + 1
// rows. That index already serves this read, so no new one was added: only 3 of
// 8,133 prod rows are internal (2026-10-05), so a partial `where not
// is_internal` copy of it would be the same index.
//
// REDESIGN (app audit 2026-09-30, 04-understand/sessions). The page picks a
// quick view (Sale or lead, Page errors, Clicks that did nothing) with its RANGE
// count, asks "what they did, but not", and reads each visit's length and pages.
// A view's count and the view's rows come from the SAME expression below (ERROR,
// DEAD, ...), so "Page errors 18" lists 18 visits. The channel is the one the
// Analytics page counts (channel-sql.mjs: a ChatGPT-tagged link is an AI chat
// link), so its channel rows' links (#372) land on the visits they counted.
//
// The per-visit lookups (country, the step probes, the replay flag) are index
// probes on one visit's events, with no received_at bound (explore-sql.mjs says
// why). The one range-wide events read — what the visits did, for the picker's
// [removed when published: a note that named a real site or a private business detail]
// to two days after the last.
import { trafficChannelOf } from './channel-sql.mjs';
import { REPORT_TZ } from './report-tz-sql.mjs';
import { dayHour, dayStart, sketchCountAgg, sketchHash, sketchRows, stateCte, sthruHour } from './rollup-core-sql.mjs';
import { RECORDINGS_HOME_VISIT } from './rollup-flag.mjs';

export const SESSIONS_PAGE = 50;

// Until this moment iPhones were stored as tablets (prod 782b5cb4). The device
// menu counts how many of each device came before it, so the page can say so.
export const DEVICE_FIX_AT = '2026-10-04T09:42:00Z';

export const SESSION_ID_RE = /^[\w.:-]{1,80}$/; // server.mjs SESSION_RE
const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
export const PATH_MAX = 200;

// CVL-503 (owner 2026-10-26, behind CVL_RECORDINGS_HOME_VISIT, rollup-flag.mjs): the room lists the visits Home counts
// (summary-sql.mjs VISIT) — not internal, a visit, not a likely bot. Off, the window is the old one.
const HOME_VISIT = RECORDINGS_HOME_VISIT ? ' and s.is_visit and not s.likely_bot' : '';
const WINDOW = `s.workspace_id = $1 and not s.is_internal${HOME_VISIT}
    and s.started_at >= ($2::date)::timestamp at time zone ${REPORT_TZ}
    and s.started_at < ($3::date + 1)::timestamp at time zone ${REPORT_TZ}`;

// TRAFFIC_CHANNEL (CVL-388): a free shopping listing is its own channel here as on Traffic's sources, so the row's link
// (#/sessions?channel=organic_shopping) lists the visits it counted. \b keeps entry_channel_detail one column.
const CHANNEL = trafficChannelOf('s');
// CVL-388 QA-013: "the visit did X" is a semi-join driven by the RARE side — the event's own rows, found through
// idx_events_v2_ws_key_time (workspace_id, event_key, received_at) from an hour before the range — instead of
// [removed when published: a note that named a real site or a private business detail]
// events arrive after it starts, and ingest clamps occurred_at to received_at + 5 min.
const SINCE = `(($2::date)::timestamp at time zone ${REPORT_TZ} - interval '1 hour')`;
const sessionsWith = (keys, extra = '') => `(select e.session_id from events_v2 e where e.workspace_id = $1
      and e.event_key in (${keys}) and not e.is_internal and e.received_at >= ${SINCE}
      and e.session_id is not null${extra})`;
// QA-013: the visit's own country (sessions.country, S6) first; the one-row probe only for visits from before it.
const COUNTRY = `coalesce(s.country, (select e.country from events_v2 e where e.workspace_id = $1
      and e.session_id = s.session_id and e.country is not null limit 1))`;
const REPLAY = `s.session_id in (select r.session_id from replay_recordings r where r.workspace_id = $1)`;
const keyCount = (keys) => `(select count(*)::int from events_v2 e where e.workspace_id = $1
      and e.session_id = s.session_id and not e.is_internal and e.event_key in (${keys}))`;
// Positive "did X": a semi-join (only ever a top-level WHERE term, where Postgres plans it as a join that can spill).
const did = (keys) => `s.session_id in ${sessionsWith(keys)}`;
// Negative "did not do X": the per-visit probe, on idx_events_v2_ws_session. As a NOT IN it would be a hashed
// [removed when published: a note that named a real site or a private business detail]
const didNot = (keys) => `not exists (select 1 from events_v2 e where e.workspace_id = $1
      and e.session_id = s.session_id and not e.is_internal and e.event_key in (${keys}))`;
// One fault, one mark: an error, or a click that did nothing (dead, swiped or raged).
// QA-098: "had an error" reads the visit's own latch (sessions.had_exception: ingest sets it, #1038; the 35-day
// [removed when published: a note that named a real site or a private business detail]
const ERROR = 's.had_exception';
const DEAD = did(`'dead_click', 'dead_swipe', 'rageclick'`);
const PAGES = keyCount(`'pageview'`);
const LENGTH_US = `(extract(epoch from (s.last_at - s.started_at)) * 1000000)::bigint`;
// Shopify's checkout reports as a visit of its own: checkout pages, no page view.
const CHECKOUT_ONLY = `(coalesce(s.entry_path, '') like '/checkouts/%' and ${didNot(`'pageview'`)})`;
// The same person's store visit from the two hours before a checkout-only visit.
const EARLIER = `(select json_build_object('id', p.session_id,
        'startedAt', to_char(p.started_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD HH24:MI'))
      from sessions p where p.workspace_id = $1 and p.visitor_id = s.visitor_id and not p.is_internal
        and p.started_at >= s.started_at - interval '2 hours' and p.started_at < s.started_at
        and coalesce(p.entry_path, '') not like '/checkouts/%'
      order by p.started_at desc, p.session_id desc limit 1)`;

// CVL-442 S9: a listed visit's four counts from ONE probe of its events (idx_ws_session), not one probe per count and
// another for the checkout-only test; the same rows counted (non-internal, by key). `kc` is joined per listed visit.
const KEY_COUNTS = `(select (count(*) filter (where e.event_key = 'rageclick'))::int rage,
      (count(*) filter (where e.event_key in ('dead_click', 'dead_swipe')))::int dead,
      (count(*) filter (where e.event_key = 'exception'))::int errors,
      (count(*) filter (where e.event_key = 'pageview'))::int pages
    from events_v2 e where e.workspace_id = $1 and e.session_id = s.session_id and not e.is_internal
      and e.event_key in ('rageclick', 'dead_click', 'dead_swipe', 'exception', 'pageview'))`;
// CHECKOUT_ONLY for a listed visit: its page views counted in kc (not exists ≡ none counted).
const KC_CHECKOUT_ONLY = `(coalesce(s.entry_path, '') like '/checkouts/%' and kc.pages = 0)`;
const ROW = `json_build_object(
      'id', s.session_id,
      'startedAt', to_char(s.started_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD HH24:MI'),
      'entryPath', s.entry_path, 'exitPath', s.exit_path, 'device', s.entry_device,
      'channel', ${CHANNEL}, 'utmSource', s.entry_utm_source, 'clickIdKind', s.entry_click_id_kind,
      'converted', s.converted, 'hasReplay', ${REPLAY}, 'country', ${COUNTRY},
      'rage', kc.rage, 'dead', kc.dead, 'errors', kc.errors, 'pages', kc.pages,
      'lengthMs', (extract(epoch from (s.last_at - s.started_at)) * 1000)::bigint,
      'checkoutOnly', ${KC_CHECKOUT_ONLY},
      'earlierVisit', case when ${KC_CHECKOUT_ONLY} then ${EARLIER} end)`;

// Sort keys: the column, and how its cursor value is written and read back. The
// started_at cursor is exact to the microsecond, so no visit is skipped or
// repeated across a page boundary; session_id breaks ties.
const SORTS = {
  started: {
    col: 's.started_at',
    cast: 'timestamptz',
    key: `to_char(s.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    re: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/,
  },
  length: { col: LENGTH_US, cast: 'bigint', key: `${LENGTH_US}::text`, re: /^\d{1,15}$/ },
  pages: { col: PAGES, cast: 'bigint', key: `${PAGES}::text`, re: /^\d{1,9}$/ },
};

const VIEWS = { converted: 's.converted', error: ERROR, deadOrRage: DEAD };
const DEVICES = {
  desktop: `s.entry_device = 'desktop'`,
  'phone-or-tablet': `s.entry_device in ('mobile', 'tablet')`,
  none: 's.entry_device is null',
};
const step = (p) => `s.session_id in ${sessionsWith(p)}`;
// CVL-388 QA-122 (0407): "visited a page" reads each visit's own distinct page paths (session_paths, written with the
// [removed when published: a note that named a real site or a private business detail]
// past the 8 s limit). "/" is every real path, so it is the visit's had_pageview flag and reads no row at all.
// A visit's pages count whatever day they were seen on (the raw read bounded them to the range; a visit that started
// in the range has its pages there, but for a clock-skewed one).
const visitedPath = (p) => `exists (select 1 from session_paths sp where sp.workspace_id = $1 and sp.session_id = s.session_id
        and strpos(lower(sp.path), lower(${p})) > 0)`;

// name → its check and its SQL. `pick` filters are a fixed choice (no bind);
// a `flag` is on only as '1'; the rest bind their value.
const FILTERS = {
  view: { pick: VIEWS },
  event: { re: KEY_RE, sql: step },
  didnt: { re: KEY_RE, sql: (p) => didNot(p) },
  path: {
    ok: (v) => v.length <= PATH_MAX,
    // "/" needs no value (an unused $n has no type): the flag.
    lit: (v) => (v === '/' ? 's.had_pageview' : null),
    sql: visitedPath,
  },
  channel: { re: /^[a-z_]{1,40}$/, sql: (p) => `${CHANNEL} = ${p}` },
  device: { pick: DEVICES },
  country: { re: /^[A-Za-z0-9]{2}$/, sql: (p) => `${COUNTRY} = ${p}` },
  replay: { flag: REPLAY },
};

// Page one only: one pass over the range for its counts — the views, the menus
// and what the visits did — whatever filters are on (the scope line gives the
// filtered count).
const FACTS = `,
-- QA-013: each flag from ONE bounded read of its own events (or recordings), joined — not a probe per visit.
fx_dead as (select distinct x.session_id from (${sessionsWith(`'dead_click', 'dead_swipe', 'rageclick'`).slice(1, -1)}) x),
fx_rep as (select distinct r.session_id from replay_recordings r where r.workspace_id = $1),
facts as materialized (
  select s.session_id, s.converted, coalesce(s.entry_device, 'none') device,
    s.started_at < '${DEVICE_FIX_AT}'::timestamptz before_fix,
    ${CHANNEL} channel, ${COUNTRY} country,
    s.had_exception err
  from sessions s
  where ${WINDOW})`;
// The site's sale-or-lead steps (the events mapped to its purchase stage with no rule): the list's caption. CVL-1042: a
// key mapped there BY A RULE (a page view only on one page) is a sale only where its rule matched, so it is not a sale
// key: it comes in SALE_RULES with its rule. A visit's own sale moment is each event's stamp (explore-sql.mjs `sale`).
const SALE_STEPS = `(select coalesce(json_agg(distinct m.event_key order by m.event_key), '[]'::json)
      from event_mappings m join stages st on st.id = m.stage_id where m.workspace_id = $1 and st.key = 'purchase' and m.rule is null)`;
const SALE_RULES = `(select coalesce(json_agg(json_build_object('key', m.event_key, 'rule', m.rule) order by m.event_key, m.rule::text), '[]'::json)
      from event_mappings m join stages st on st.id = m.stage_id where m.workspace_id = $1 and st.key = 'purchase' and m.rule is not null)`;
/** CVL-889 S5: the same, on its own ($1 the site), for the visits a funnel step's door lists. */
export const SALE_STEPS_SQL = `select ${SALE_STEPS} sale_steps`;
const counted = (from) => `(select coalesce(json_agg(json_build_object('v', c.v, 'n', c.n) order by c.n desc, c.v), '[]'::json) from ${from} c)`;
const TOTALS = `,
  'total', (select count(*)::int from facts),
  'counts', json_build_object(
    'views', (select json_build_object('all', count(*)::int,
        'converted', (count(*) filter (where converted))::int, 'error', (count(*) filter (where err))::int,
        -- counted by a semi-join each (fx_* are distinct ids), not a left join onto every visit of the range.
        'deadOrRage', (select count(*)::int from facts f where f.session_id in (select session_id from fx_dead)),
        'withReplay', (select count(*)::int from facts f where f.session_id in (select session_id from fx_rep))) from facts),
    'channel', ${counted('(select channel v, count(*)::int n from facts group by 1)')},
    'device', (select coalesce(json_agg(json_build_object('v', d.v, 'n', d.n, 'beforeFix', d.b) order by d.n desc, d.v), '[]'::json)
      from (select device v, count(*)::int n, (count(*) filter (where before_fix))::int b from facts group by 1) d),
    'country', ${counted('(select country v, count(*)::int n from facts where country is not null group by 1)')}),
  'saleSteps', ${SALE_STEPS},
  'saleRules', ${SALE_RULES}`;
// Pane 5 (#1133): the filtered visits counted in ONE pass (mc), so a filter's semi-join runs once for both numbers, not
// [removed when published: a note that named a real site or a private business detail]
// checkout probes run only for checkout entries, as the WHERE did.
const MATCHED_CTE = `,
mc as materialized (select count(*)::int n, (count(*) filter (where ${CHECKOUT_ONLY}))::int co,
    (count(*) filter (where ${CHECKOUT_ONLY} and ${EARLIER} is not null))::int ce from hit s)`;
const MATCHED = `,
  'matched', (select n from mc),
  'checkoutOnly', (select json_build_object('n', co, 'withEarlier', ce) from mc)`;

/**
 * The /sessions read for one page. `sp` is the request's URLSearchParams; $1-$3
 * are (ws, from, to) and `params` continue from $4. Throws on any value it does
 * not recognise (the route answers 400). `key` names everything the SQL and its
 * parameters depend on, for the response cache.
 */
export function buildSessionsSql(sp) {
  const sortName = sp.get('sort') ?? 'started';
  const sort = Object.hasOwn(SORTS, sortName) ? SORTS[sortName] : null;
  const dir = sp.get('dir') ?? 'desc';
  if (!sort || (dir !== 'asc' && dir !== 'desc')) throw new Error('bad sort');
  const params = [];
  const bind = (v) => `$${params.push(v) + 3}`;
  const norm = { sort: sortName, dir };
  const where = [];
  for (const [name, f] of Object.entries(FILTERS)) {
    const raw = sp.get(name);
    const v = name === 'path' ? (raw ?? '').trim() : raw;
    if (v == null || v === '') continue;
    let sql;
    if (f.pick) sql = Object.hasOwn(f.pick, v) ? f.pick[v] : null;
    else if (f.flag) sql = v === '1' ? f.flag : null;
    else if (!(f.re ? f.re.test(v) : f.ok(v))) sql = null;
    else sql = f.lit?.(v) ?? f.sql(bind(v));
    if (sql == null) throw new Error(`bad ${name}`);
    where.push(sql);
    norm[name] = v;
  }
  const cursor = sp.get('cursor');
  let after = '';
  if (cursor != null) {
    const [k, id, extra] = cursor.split(',');
    if (extra !== undefined || !sort.re.test(k ?? '') || !SESSION_ID_RE.test(id ?? '')) throw new Error('bad cursor');
    after = `and (y.c, y.session_id) ${dir === 'desc' ? '<' : '>'} (${bind(k)}::${sort.cast}, ${bind(id)})`;
    norm.cursor = cursor;
  }
  const order = (a) => `${a}.c ${dir}, ${a}.session_id ${dir}`;
  const first = cursor == null;
  // QA-122: a path-filtered first page counts its visits (mc) as well as paging them, so its per-visit probe runs once,
  // [removed when published: a note that named a real site or a private business detail]
  // keeps paging sessions in index order and counting with a narrow scan, not a tuplestore of most of the window.
  const sql = `
with hit as ${first && norm.path ? 'materialized' : 'not materialized'} (
  select s.* from sessions s where ${WINDOW}${where.map((w) => `\n    and ${w}`).join('')}),
page as materialized (
  select x.*, row_number() over (order by ${order('x')}) rn from (
    select y.* from (select s.*, ${sort.col} c, ${sort.key} k from hit s) y where true ${after}
    order by ${order('y')} limit ${SESSIONS_PAGE + 1}) x)${first ? FACTS : ''}${first && where.length ? MATCHED_CTE : ''}
select json_build_object(
  'sessions', (select coalesce(json_agg(${ROW} order by s.rn), '[]'::json)
      from page s cross join lateral ${KEY_COUNTS} kc where s.rn <= ${SESSIONS_PAGE}),
  'next', (select s.k || ',' || s.session_id from page s where s.rn = ${SESSIONS_PAGE}
      and exists (select 1 from page p where p.rn > ${SESSIONS_PAGE}))${first ? TOTALS : ''}${
    first && where.length ? MATCHED : ''}
) blob`;
  return { sql, params, key: new URLSearchParams(norm).toString() };
}

/**
 * CVL-889 S5, "Who stopped here?": one report day's visits that stopped at a funnel step, newest first, as the list's
 * own rows. `ids` is explore-sql.mjs buildFunnelStoppedSql's (its $2 = $3 = the day) and `k` its step params; after
 * them $k+4 and $k+5 continue after a listed visit (started_at, session_id; both null on a day's first page) and $k+6 is
 * how many rows to list. `next` names the last listed visit when the day has more.
 */
export const stoppedDaySql = (ids, k) => `with st as materialized (${ids}),
page as materialized (select x.*, row_number() over (order by x.started_at desc, x.session_id desc) rn from (
  select s.* from sessions s where s.workspace_id = $1 and s.session_id in (select session_id from st)
    and ($${k + 4}::timestamptz is null or (s.started_at, s.session_id) < ($${k + 4}::timestamptz, $${k + 5}::text))
  order by s.started_at desc, s.session_id desc limit $${k + 6}::int + 1) x)
select json_build_object(
  'sessions', (select coalesce(json_agg(${ROW} order by s.rn), '[]'::json)
      from page s cross join lateral ${KEY_COUNTS} kc where s.rn <= $${k + 6}::int),
  'next', (select to_char(s.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || ',' || s.session_id
      from page s where s.rn = $${k + 6}::int and exists (select 1 from page p where p.rn > $${k + 6}::int))
) blob`;

// QA-013: WHAT THE VISITS DID — the "what they did" picker's counts, a read of its own (/sessions-did), cached per
// range whatever the filters, so the list never waits on it. It is the one range-wide events read (every event of
// [removed when published: a note that named a real site or a private business detail]
// SESSIONS_DID_KEYS_SQL names the steps seen in the range from the hourly rollup's event keys, with no counts —
// the picker still works, and says its counts are not available, never a number it did not count.
export const SESSIONS_DID_SQL = `
with v as (select s.session_id from sessions s where ${WINDOW}),
-- [removed when published: a note that named a real site or a private business detail]
-- deduplicated first, which the planner can hash, then counted.
d as (select k.v, count(*)::int n from (select distinct e.event_key v, e.session_id from events_v2 e
  where e.workspace_id = $1 and not e.is_internal
    and e.received_at >= ($2::date)::timestamp at time zone ${REPORT_TZ} - interval '1 hour'
    and e.received_at < ($3::date + 1)::timestamp at time zone ${REPORT_TZ} + interval '2 days'
    and e.session_id in (select session_id from v)) k
  group by 1)
select json_build_object('did', ${counted('d')}, 'counted', true) blob`;

/**
 * CVL-388 QA-098: SESSIONS_DID_SQL from the flip-2 grain `key_sessions` (rollup-v389-grains.mjs; rollup-read.mjs READS
 * 'sessions-did', on a V389 site only): the visits that started on the closed days (through sessions_through) from the
 * grain's sketches, and the ones after it read raw, as SESSIONS_DID_SQL reads them; a visit counted once, the sketch
 * union, never a sum. A key whose sketch was cut is an estimate and says so (`about`).
 */
export const sessionsDidRollupSql = (form) => `with ${stateCte(form, { w: '$4', sthru: '$5' })},
r as (select r.k1 v, h, r.ids_cut c from rollup_hour ${sketchRows('r')}
  where r.workspace_id = $1 and r.grain = 'key_sessions' and r.hour >= ${dayHour('$2::date')}
    and r.hour < least(${dayHour('$3::date + 1')}, ${sthruHour('(select sthru from st)')})),
tv as (select s.session_id from sessions s where ${WINDOW} and s.started_at >= ${dayStart('(select sthru from st) + 1')}),
td as (select distinct e.event_key v, e.session_id from events_v2 e
  where e.workspace_id = $1 and not e.is_internal
    and e.received_at >= greatest(($2::date)::timestamp at time zone ${REPORT_TZ}, ${dayStart('(select sthru from st) + 1')}) - interval '1 hour'
    and e.received_at < ($3::date + 1)::timestamp at time zone ${REPORT_TZ} + interval '2 days'
    and e.session_id in (select session_id from tv)),
u as (select v, h, c from r union all select v, ${sketchHash('session_id')}, false from td),
d as (select v, ${sketchCountAgg('h', 'c')}::int n, coalesce(bool_or(c), false) about from u group by v)
select json_build_object('did', (select coalesce(json_agg(case when d.about then json_build_object('v', d.v, 'n', d.n, 'about', true)
      else json_build_object('v', d.v, 'n', d.n) end order by d.n desc, d.v), '[]'::json) from d), 'counted', true) blob`;

export const SESSIONS_DID_KEYS_SQL = `
select json_build_object('did', coalesce((select json_agg(json_build_object('v', k.k1, 'n', null) order by k.k1)
    from (select distinct r.k1 from rollup_hour r where r.workspace_id = $1 and r.grain = 'key'
      and r.hour >= ${dayHour('$2::date')} and r.hour < ${dayHour('$3::date + 1')}) k), '[]'::json),
  'counted', false) blob`;

// THE HEADER SEARCH'S VISITS. Runs on typed input (3+ characters), never on
// open. An exact visit id is found at any age (one sessions_pkey probe); an id
// prefix or a piece of the entry page is matched over the last 60 days, newest
// first, at most 10. The prefix cannot ride sessions_pkey: the database
// collation is en_US.UTF-8, where LIKE 'x%' does not use a btree. It never reads
// events_v2. $2 is the term as typed, $3 its lower-case LIKE-escaped form.
export const SESSION_SEARCH_SQL = `
with found as (
  (select s.session_id, s.entry_path, s.entry_device, s.started_at from sessions s
    where s.workspace_id = $1 and s.session_id = $2 and not s.is_internal)
  union
  (select s.session_id, s.entry_path, s.entry_device, s.started_at from sessions s
    where s.workspace_id = $1 and not s.is_internal and s.started_at >= now() - interval '60 days'
      and (lower(s.session_id) like $3::text || '%' or lower(s.entry_path) like '%' || $3::text || '%')
    order by s.started_at desc limit 10))
select json_build_object('sessions', coalesce(json_agg(json_build_object(
    'id', f.session_id, 'entryPath', f.entry_path, 'device', f.entry_device,
    'startedAt', to_char(f.started_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD HH24:MI'))
  order by f.started_at desc, f.session_id), '[]'::json)) blob
from (select * from found order by started_at desc, session_id limit 10) f`;

/** [term, pattern] for SESSION_SEARCH_SQL from the typed text; throws under 3 or over 80 characters. */
export function sessionSearchParams(raw) {
  const q = String(raw ?? '').trim();
  if (q.length < 3 || q.length > 80) throw new Error('bad search');
  return [q, q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)];
}
