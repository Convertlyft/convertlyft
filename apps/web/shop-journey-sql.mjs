// Plain .mjs (declarations in shop-journey-sql.d.mts), beside the other report statements.
/**
 * CVL-474: the statements behind the five shop-journey reads (apps/mcp-server/lib/tools/shop-journey.ts).
 * Aggregates only: no statement here returns a session id, a visitor id, a city or a user agent. Every one is
 * bound to one workspace and one window.
 *
 * $1 workspace · $2 / $3 the window's first and last instant (dayInstants: whole UTC days on the doors).
 *
 * A VISIT IS cvl_kpi'S VISIT: a session that is not the owner's own (`not is_internal`) and is Home's visit
 * (summary-sql.mjs VISIT: `is_visit and not likely_bot`), the filter kpi-sql.mjs applies.
 *
 * TWO KINDS OF READ.
 *   - sessions / session_paths (page baselines, traffic): one row per visit, through idx_sessions_ws_started and
 *     the session_paths primary key.
 *   - events_v2 (checkout values, site search, checkout health): one event key family at a time, through the
 *     (workspace_id, event_key, received_at) index every partition carries. events_v2 is partitioned by
 *     received_at, so the window is bounded on received_at too, an hour either side of the occurred_at window
 * [removed when published: a note that named a real site or a private business detail]
 *     hour late), which prunes partitions and bounds the index range. The occurred_at window then decides what
 * [removed when published: a note that named a real site or a private business detail]
 *     JOURNEY_LIMITS (packages/tools/src/shop-journey-tool-specs.ts).
 */
import { TRAFFIC_SOURCE, deviceClass } from './channel-sql.mjs';
import { VISIT } from './summary-sql.mjs';
import { formHoldsSig } from './form-purpose-sql.mjs';

/** Home's visit (summary-sql.mjs VISIT, as kpi-sql.mjs counts it) on an aliased sessions row. */
const visitOf = (alias) => VISIT.replace(/\b(is_visit|likely_bot)\b/g, `${alias}.$1`);

/** The visits of the window, on `sessions s`. */
const VISITS = `s.workspace_id = $1 and not s.is_internal and ${visitOf('s')}
  and s.started_at >= $2::timestamptz and s.started_at <= $3::timestamptz`;

/**
 * Join a row carrying `session_id` (alias `x`) to its visit; rows of a non-visit drop out. The started_at bound
 * (a visit starts before its events, and none lasts a day) keeps the join on idx_sessions_ws_started: without it
 * the planner hashed every session of the workspace.
 */
const AS_VISIT = (x) =>
  `join sessions s on s.workspace_id = $1 and s.session_id = ${x}.session_id and not s.is_internal and ${visitOf('s')}
    and s.started_at >= $2::timestamptz - interval '1 day' and s.started_at <= $3::timestamptz`;

/** The events of the window on `events_v2 e`, bounded on the partition key too. */
const EVENTS = `e.workspace_id = $1 and not e.is_internal and e.session_id is not null
  and e.received_at >= $2::timestamptz - interval '1 hour' and e.received_at < $3::timestamptz + interval '1 hour'
  and e.occurred_at >= $2::timestamptz and e.occurred_at <= $3::timestamptz`;

// ── cvl_page_baselines ────────────────────────────────────────────────────────

/** Visits and converted visits per landing page (sessions.entry_path), as Traffic › Sources counts landing pages. */
export const ENTRY_PAGES_SQL = `select coalesce(s.entry_path, '') path, count(*)::int visits,
    (count(*) filter (where s.converted))::int converted
  from sessions s where ${VISITS}
  group by 1`;

/**
 * $4 a page's address forms (text[]): the visits that viewed it anywhere in the visit (session_paths), and how many
 * of them converted. session_paths keeps the address as the browser sent it, so each one is compared lower-cased and
 * without a trailing slash with the page's path key and its percent-encoded form (shop-journey.ts addressForms).
 * NOT cvl_page_path_key(sp.path), on purpose: that plpgsql call on every path of every visit measured ~4x slower on
 * [removed when published: a note that named a real site or a private business detail]
 * probe (JOURNEY_LIMITS.viewedBudget) to a quarter. The difference is narrow: an address the browser sent with a
 * doubled slash is not matched. SITE_SEARCH_SQL calls the key itself, only for the visits of shown terms.
 * LATERAL ... LIMIT 1 reads one visit's few paths through the session_paths key (one probe per visit); as a plain
 * EXISTS the planner may scan the whole table (it has no path index) when it guesses the page is rare.
 */
export const VIEWED_PATH_SQL = `select count(*)::int visits, (count(*) filter (where s.converted))::int converted
  from sessions s
  join lateral (select 1 hit from session_paths sp
    where sp.workspace_id = $1 and sp.session_id = s.session_id
      and coalesce(nullif(lower(rtrim(sp.path, '/')), ''), '/') = any($4::text[]) limit 1) v on true
  where ${VISITS}`;

// ── cvl_traffic_breakdown ─────────────────────────────────────────────────────

export const TRAFFIC_GROUPS = ['country', 'hour', 'device', 'source', 'landing_page'];

/** Each group's key, from the visit's own columns. Fixed text only: nothing a caller sends reaches the SQL. */
const GROUP_KEY = {
  country: `coalesce(s.country, '')`,
  // $4: the site's own time zone (workspaces.report_timezone), passed as a value.
  hour: `extract(hour from s.started_at at time zone $4)::int::text`,
  device: deviceClass('s.entry_device'),
  // Traffic › Sources' nine sources (channel-sql.mjs). Its columns are unqualified: `s` is the only row in scope.
  source: TRAFFIC_SOURCE,
  landing_page: `coalesce(s.entry_path, '')`,
};

/**
 * Per group: visits, converted visits, NEW visits (no earlier session of the same visitor on this site, through
 * idx_sessions_ws_visitor_started) and the median engaged time over visits with any (as cvl_kpi's median). One more
 * row with k null carries the window's totals (GROUPING SETS); no group's own key is ever null.
 */
export function trafficSql(group) {
  if (!Object.hasOwn(GROUP_KEY, group)) throw new Error(`unknown traffic group: ${group}`);
  return `with v as (
    select ${GROUP_KEY[group]} k, s.converted, s.engaged_ms,
      not exists (select 1 from sessions p where p.workspace_id = $1 and p.visitor_id = s.visitor_id
        and p.started_at < s.started_at) is_new
    from sessions s where ${VISITS})
  select v.k, count(*)::int visits, (count(*) filter (where v.converted))::int converted,
    (count(*) filter (where v.is_new))::int new_visits,
    percentile_cont(0.5) within group (order by v.engaged_ms) filter (where v.engaged_ms > 0) engaged_ms_median
  from v group by grouping sets ((v.k), ()) order by visits desc, v.k`;
}

// ── cvl_checkout_values ───────────────────────────────────────────────────────

/**
 * One row per (currency, whole cart value at checkout start, paid, ordered): visits that started a checkout, by
 * the value of the LAST checkout start of the visit, and whether the visit then sent a payment submission and an
 * order. A checkout start with no numeric value (or none a cart could have: negative, or 1e15 and over) has value
 * null. Whole units: every bucket width is a whole
 * number, so floor(value / width) = floor(floor(value) / width).
 */
export const CHECKOUT_VALUES_SQL = `with e as (
    select e.session_id, e.event_key k, e.occurred_at t,
      case when jsonb_typeof(e.properties->'value') = 'number' then (e.properties->>'value')::numeric end v,
      nullif(upper(btrim(e.properties->>'currency')), '') cur
    from events_v2 e
    where ${EVENTS} and e.event_key in ('checkout_start', 'payment_info', 'purchase')),
  c as (
    select e.session_id,
      (array_agg(e.v order by e.t desc) filter (where e.k = 'checkout_start'))[1] v,
      (array_agg(e.cur order by e.t desc) filter (where e.k = 'checkout_start'))[1] cur,
      bool_or(e.k = 'payment_info') paid, bool_or(e.k = 'purchase') ordered
    from e group by 1 having bool_or(e.k = 'checkout_start'))
  select c.cur currency, case when c.v >= 0 and c.v < 1e15 then floor(c.v)::float8 end value, c.paid, c.ordered,
    count(*)::int visits
  from c ${AS_VISIT('c')}
  group by 1, 2, 3, 4`;

// ── cvl_checkout_health ───────────────────────────────────────────────────────

/** How long an add_to_cart may arrive around a press and still answer it. */
export const PRESS_BEFORE_S = 5;
export const PRESS_AFTER_S = 60;

/**
 * Add-to-cart presses (cart_button form submits, form-kind.ts) and the add_to_cart event answering each: the
 * earliest add_to_cart of the same visit from PRESS_BEFORE_S before the press to PRESS_AFTER_S after it. The two
 * events are stamped by two scripts (the tag and the shop's pixel), so an answer can read a little before its
 * press; that counts as 0 ms. One row: presses, unanswered presses, visits that pressed, visits that pressed and
 * sent no add_to_cart at all, add_to_cart events, and the answer time's median / p75 / p90 in ms.
 */
export const PRESS_SQL = `with e as (
    select e.session_id, e.event_key k, e.occurred_at t
    from events_v2 e
    where ${EVENTS}
      and (e.event_key = 'add_to_cart' or (e.event_key = 'cart_button' and e.properties->>'form_event' = 'form_submit'))),
  p as (
    select e.session_id, e.k, e.t,
      min(e.t) filter (where e.k = 'add_to_cart') over (partition by e.session_id order by e.t
        range between interval '${PRESS_BEFORE_S} seconds' preceding and interval '${PRESS_AFTER_S} seconds' following) a,
      bool_or(e.k = 'add_to_cart') over (partition by e.session_id) any_add
    from e),
  q as (select p.* from p ${AS_VISIT('p')})
  select (count(*) filter (where k = 'cart_button'))::int presses,
    (count(*) filter (where k = 'cart_button' and a is null))::int unanswered,
    (count(distinct session_id) filter (where k = 'cart_button'))::int press_visits,
    (count(distinct session_id) filter (where k = 'cart_button' and not any_add))::int press_visits_no_add,
    (count(*) filter (where k = 'add_to_cart'))::int add_events,
    percentile_cont(array[0.5, 0.75, 0.9]) within group (order by greatest(0, extract(epoch from a - t) * 1000))
      filter (where k = 'cart_button' and a is not null) ms
  from q`;

/**
 * CVL-519 S2: PRESS_SQL's presses by the button that sent the form and the page it was on, with the same answer
 * rule. The button is the one the tag read off the press (`button`), else its form's first button with words, from
 * the form's description ingest keeps once per form (form_purposes.descriptor, by the press's form_sig: ingest drops
 * form_desc from the event), so presses stored before the tag read the button group too; a − or + quantity step has
 * no words. `named`: presses whose button the tag read itself. Labels are the site's own words, scrubbed by the tag.
 */
export const PRESS_BUTTONS_SQL = `with e as (
    select e.session_id, e.event_key k, e.occurred_at t, coalesce(e.path, '') path,
      nullif(e.properties->>'button', '') pressed, e.properties->>'form_sig' sig
    from events_v2 e
    where ${EVENTS}
      and (e.event_key = 'add_to_cart' or (e.event_key = 'cart_button' and e.properties->>'form_event' = 'form_submit'))),
  p as (
    select e.*,
      min(e.t) filter (where e.k = 'add_to_cart') over (partition by e.session_id order by e.t
        range between interval '${PRESS_BEFORE_S} seconds' preceding and interval '${PRESS_AFTER_S} seconds' following) a
    from e),
  q as (select p.* from p ${AS_VISIT('p')} where p.k = 'cart_button'),
  r as (
    select q.*, coalesce(q.pressed, (select x from jsonb_array_elements_text(case when jsonb_typeof(fp.descriptor->'b') = 'array'
        then fp.descriptor->'b' else '[]'::jsonb end) x where length(regexp_replace(x, '[[:punct:][:space:]]', '', 'g')) >= 2 limit 1), '') button
    from q left join form_purposes fp on fp.workspace_id = $1 and ${formHoldsSig('fp', 'q.sig')})
  select button, path, count(*)::int presses, (count(*) filter (where a is null))::int unanswered,
    (count(*) filter (where pressed is not null))::int named
  from r group by 1, 2`;

/** The highest payment-submission count a bucket names; more fall in the last bucket ("4 or more"). */
export const PAY_TOP = 4;

/**
 * Payment submissions (payment_info) and orders (purchase) per visit. One `blob`: buckets by submissions in the
 * visit (1 … PAY_TOP or more) with their orders; visits that submitted payment without an order, and how many of
 * those belong to a visitor who ordered in another visit of the window; and orders from visits that sent no
 * payment submission (an express checkout can skip that step). The visitor is used inside the statement only.
 */
export const PAYMENT_SQL = `with e as (
    select e.session_id, e.event_key k
    from events_v2 e
    where ${EVENTS} and e.event_key in ('payment_info', 'purchase')),
  v as (
    select e.session_id, max(s.visitor_id::text) visitor, (count(*) filter (where e.k = 'payment_info'))::int pays,
      bool_or(e.k = 'purchase') ordered
    from e ${AS_VISIT('e')}
    group by 1)
  select json_build_object(
    'buckets', (select coalesce(json_agg(json_build_object('submissions', b, 'visits', n, 'orders', o) order by b), '[]'::json)
      from (select least(pays, ${PAY_TOP}) b, count(*)::int n, (count(*) filter (where ordered))::int o
        from v where pays > 0 group by 1) x),
    'paid_visits', (select count(*)::int from v where pays > 0),
    'paid_no_order', (select count(*)::int from v where pays > 0 and not ordered),
    'paid_no_order_ordered_elsewhere', (select count(*)::int from v a where a.pays > 0 and not a.ordered
      and exists (select 1 from v b where b.visitor = a.visitor and b.ordered and b.session_id <> a.session_id)),
    'order_visits', (select count(*)::int from v where ordered),
    'orders_without_payment_step', (select count(*)::int from v where ordered and pays = 0)) blob`;

// ── cvl_site_search ───────────────────────────────────────────────────────────

/** The most terms the statement hands back (after the visitor floor); the tool shows `limit` of them. */
export const SEARCH_ROWS = 300;

/**
 * Site search (site_search, properties.term) per term: the term lower-cased, trimmed and cut at 60 characters,
 * shown only when $4 or more distinct visitors searched it (the floor is applied here, so a rarer term never
 * leaves the database). Per term: visits, searches, distinct visitors, visits that opened a product page in the
 * same visit (session_paths: a /products/ address, or a page typed product, confirmed or estimated, by its stored
 * address) and converted visits. `totals` counts every search visit, every search and how many terms the floor
 * held back, so a short list is not mistaken for little searching.
 */
export const SITE_SEARCH_SQL = `with e as (
    select e.session_id, btrim(left(lower(btrim(e.properties->>'term')), 60)) term
    from events_v2 e
    where ${EVENTS} and e.event_key = 'site_search'),
  t as (
    select e.term, e.session_id, max(s.visitor_id::text) visitor, bool_or(s.converted) converted, count(*)::int n
    from e ${AS_VISIT('e')}
    where coalesce(e.term, '') <> ''
    group by 1, 2),
  k as (select term, count(distinct visitor)::int visitors from t group by term),
  shown as (select term, visitors from k where visitors >= $4::int),
  products as (select pt.path_key from page_types pt
    where pt.workspace_id = $1 and pt.type = 'product' and pt.status in ('confirmed', 'estimated')),
  -- LATERAL ... LIMIT 1: one probe of the session_paths key per search visit. As a plain EXISTS the planner
  -- hashed every product-page row of the workspace instead (a scan of the whole table, all time).
  x as (
    select t.term, t.session_id, t.n, t.converted, o.hit is not null opened
    from t join shown using (term)
    left join lateral (select 1 hit from session_paths sp where sp.workspace_id = $1 and sp.session_id = t.session_id
        and (sp.path like '/products/_%' or sp.path like '/%/products/_%' or cvl_page_path_key(sp.path) in (select path_key from products))
      limit 1) o on true),
  r as (
    select x.term, count(*)::int visits, sum(x.n)::int searches, (count(*) filter (where x.opened))::int opened_product,
      (count(*) filter (where x.converted))::int converted
    from x group by 1)
  select json_build_object(
    'terms', (select coalesce(json_agg(json_build_object('term', r.term, 'visits', r.visits, 'searches', r.searches,
        'visitors', sh.visitors, 'opened_product', r.opened_product, 'converted', r.converted)
        order by r.visits desc, r.searches desc, r.term), '[]'::json)
      from (select * from r order by visits desc, searches desc, term limit ${SEARCH_ROWS}) r join shown sh using (term)),
    'search_visits', (select count(distinct session_id)::int from t),
    'searches', (select coalesce(sum(n), 0)::int from t),
    'terms_total', (select count(*)::int from k),
    'terms_below_floor', (select count(*)::int from k where visitors < $4::int)) blob`;

// ── How much a read would look through, day by day, before it runs ────────────

/**
 * $4 event keys, $5 the window's zone: per day (d, YYYY-MM-DD), the events of those keys the window's events reads
 * would look through, counted from the (workspace_id, event_key, received_at) index alone (an index-only scan; no
 * event row is read).
 */
export const EVENT_DAYS_SQL = `select (e.received_at at time zone $5)::date::text d, count(*)::int n from events_v2 e
  where e.workspace_id = $1 and e.event_key = any($4::text[])
    and e.received_at >= $2::timestamptz - interval '1 hour' and e.received_at < $3::timestamptz + interval '1 hour'
  group by 1`;

/** $4 the window's zone: per day, every visit row that started (an upper bound on the visits a read probes). */
export const VISIT_DAYS_SQL = `select (s.started_at at time zone $4)::date::text d, count(*)::int n from sessions s
  where s.workspace_id = $1 and s.started_at >= $2::timestamptz and s.started_at <= $3::timestamptz
  group by 1`;
