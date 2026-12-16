// SQL for the explore pages: sessions, paths, heatmaps, replays, team, and the
// funnel builder (Live's stream is events-recent-sql.mjs; digests, digests-sql.mjs). Same shape as
// live-sql.mjs: every query returns one row with a json `blob` column.
//
// Per-session lookups (sessions-sql.mjs and REPLAYS_SQL counts, SESSION_EVENTS_SQL)
// carry no received_at bound, on purpose: started_at is the first event PROCESSED,
// [removed when published: a note that named a real site or a private business detail]
// 2026-10-04: an event received 5m00.005s before its session's started_at;
// replays up to 18 min ahead). They are index lookups per partition, not scans.

// The Sessions list (/sessions) lives in sessions-sql.mjs.
import { TRAFFIC_CHANNEL } from './channel-sql.mjs';
import { REPORT_TZ } from './report-tz-sql.mjs';
import { VISIT } from './summary-sql.mjs';
import { elementNameSql, elementTextSql } from './element-name-sql.mjs';
import { notAFormEvent } from './form-purpose-sql.mjs';

/**
 * One visit's events and header. `src` is where its events are: events_v2, or (CVL-582 S17c) the visit's rows read
 * from the cold archive once its month is dropped, passed as $3 (SESSION_ARCHIVED_SQL): the same answer either way.
 */
export const sessionEventsSql = (src = 'events_v2') => `
select json_build_object(
  'events', (select coalesce(json_agg(json_build_object(
      't', to_char(e.occurred_at at time zone ${REPORT_TZ}, 'HH24:MI:SS'),
      'key', e.event_key, 'path', e.path,
      'detail', case
        when e.event_key = 'scroll' then e.properties->>'depth'
        when e.event_key = 'outbound_click' then e.properties->>'href'
        when e.event_key = 'contact_click' then e.properties->>'method'
        when e.event_key in ('exception', 'resource_error')
          then coalesce(e.properties->>'message', e.properties->>'url')
        when e.event_key in ('dead_click', 'autocapture', 'rageclick')
          then left(${elementNameSql("e.properties->'elements'->0")}, 80)
        else null end,
      -- CVL-562: whether that detail is the element's own words (quoted on screen) or our description of it.
      'quote', case when e.event_key in ('dead_click', 'autocapture', 'rageclick')
          and jsonb_typeof(e.properties->'elements'->0) = 'object' then ${elementTextSql("e.properties->'elements'->0")} is not null end,
      -- Errors only: their Errors-room group, and whether that room placed it in
      -- the owner's own code and kept it (fix batch m3–4, Replays #9: red is for those).
      'issue', case when e.event_key = 'exception' and e.issue_fingerprint not like 'own:%' then e.issue_fingerprint end,
      'own', case when e.event_key = 'exception' then exists (select 1 from issue_groups g where g.workspace_id = $1
        and g.fingerprint = e.issue_fingerprint and g.owner = 'yours' and g.status <> 'ignored') end,
      -- CVL-1042: the visit's sale moment is the event ingest stamped on the sale step (its rule matched), not its key.
      'sale', coalesce(e.stage_id in (select st.id from stages st join funnels f on f.id = st.funnel_id
        where f.workspace_id = $1 and st.key = 'purchase'), false)
    ) order by e.occurred_at, e.event_id), '[]'::json)
    from ${src} e where e.workspace_id = $1 and e.session_id = $2 and not e.is_internal),
  'session', (select row_to_json(x) from (select session_id, entry_path, entry_device device,
      ${TRAFFIC_CHANNEL} channel, engaged_ms, event_count, converted, crashed,
      entry_utm_source "utmSource", entry_click_id_kind "clickIdKind",
      (select e.country from ${src} e where e.workspace_id = $1 and e.session_id = $2
        and e.country is not null order by e.occurred_at, e.event_id limit 1) country,
      to_char(started_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD HH24:MI') started_at,
      -- The Sessions pane's header (redesign, app audit 2026-09-30): when the visit
      -- ended, its length and pages, and its channel as Analytics and the list count it.
      to_char(last_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD HH24:MI') "lastAt",
      (extract(epoch from (last_at - started_at)) * 1000)::bigint "lengthMs",
      (select count(*)::int from ${src} e where e.workspace_id = $1 and e.session_id = $2
        and not e.is_internal and e.event_key = 'pageview') pages,
      ${TRAFFIC_CHANNEL} "countedChannel"
    from sessions where workspace_id = $1 and session_id = $2) x),
  -- The drawer's Watch replay reads this, not the list row: a visit opened from
  -- a link outside the loaded page still has its recording (fix batch m3–4, PR8).
  'hasReplay', exists (select 1 from replay_recordings r where r.workspace_id = $1 and r.session_id = $2)
) blob`;
export const SESSION_EVENTS_SQL = sessionEventsSql();
export const SESSION_ARCHIVED_SQL = sessionEventsSql('jsonb_populate_recordset(null::events_v2, $3::jsonb)');

// /events-recent lives in events-recent-sql.mjs; re-exported for its importers.
export { EVENTS_RECENT_LIMIT, EVENTS_RECENT_TIERS, EVENTS_RECENT_SQL } from './events-recent-sql.mjs';

// /paths lives in paths-sql.mjs; re-exported for its importers.
export { PATHS_SQL } from './paths-sql.mjs';

// The page picker. $2/$3 (nullable dates) are the range on screen: `n` counts
// only what falls inside it, `nAll` counts every sample we hold for that page.
//
// OBS-22. This was date-blind — it listed every page that ever had a sample, so
// picking one could land on "0 pointer samples" with nothing said about why. A
// page with nothing in range is still OFFERED, because hiding it would make a
// page vanish when the range narrows, which is its own confusion; the picker
// says the shortfall beside the name instead.
//
// The 60-row cap is now a cap on PAGES, not on page-and-device rows, so the
// picker's caption can say "the 60 busiest pages" and have that be true.
export const HEATMAP_META_SQL = `
with hp as (select path, device,
    count(*) filter (where $2::date is null
      or (occurred_at at time zone ${REPORT_TZ})::date between $2 and $3) n,
    count(*) n_all
  from heatmap_points where workspace_id = $1 group by 1, 2),
  busiest as (select path from hp group by path
    order by sum(n) desc, sum(n_all) desc, path limit 60)
select json_build_object(
  'pages', (select coalesce(json_agg(json_build_object(
      'path', hp.path, 'device', hp.device, 'n', hp.n, 'nAll', hp.n_all)
      order by hp.n desc, hp.n_all desc, hp.path, hp.device), '[]'::json)
    from hp join busiest using (path))
) blob`;

// $4/$5 (nullable dates) window cells/elements/n/maxY on occurred_at;
// prevN = same-length window immediately before $4 (null without a window).
// [removed when published: a note that named a real site or a private business detail]
// occurred_at, so the (workspace, path, device, occurred_at) index reads only the
// window. received_at bounds it too, with a day of slack: heatmap ingest does not
// clamp occurred_at, and prod's fastest clock ran 12h59m ahead (2026-10-05).
export const HEATMAP_SQL = `
with shot as (select page_h from screenshots
    where workspace_id = $1 and path = $2 and device = $3
    order by captured_at desc nulls last limit 1),
  hp as (select h.*, coalesce(h.target_fixed, false) fixed,
    case
      -- Absolute pixels onto the image being drawn on.
      when h.y_abs is not null and (select page_h from shot) > 0
        then least(100, greatest(0, h.y_abs::numeric * 100 / (select page_h from shot)))
      -- Older row: a percentage of the page height AS IT WAS. Rescaled through
      -- its own doc_h so it lands where it did, not where today's page is.
      when h.page_y_pct is not null and h.doc_h is not null and (select page_h from shot) > 0
        then least(100, greatest(0, h.page_y_pct::numeric * h.doc_h / (select page_h from shot)))
      when h.page_y_pct is not null then h.page_y_pct::numeric
      else null
    end y_page
    from heatmap_points h where h.workspace_id = $1 and h.path = $2 and h.device = $3
    and ($4::date is null or (h.occurred_at >= ($4::date)::timestamp at time zone ${REPORT_TZ}
      and h.occurred_at < ($5::date + 1)::timestamp at time zone ${REPORT_TZ}
      and h.received_at >= ($4::date)::timestamp at time zone ${REPORT_TZ} - interval '1 day'))),
  hl as (select element_chain, nullif(left(btrim(regexp_replace(element_text, '[[:space:]]+', ' ', 'g')), 120), '') txt
    from hp where element_chain is not null)
select json_build_object(
  -- The label a person would recognise, beside the selector: each element's
  -- three most common texts BY COUNT (Heatmaps redesign, 2026-10-06). It was
  -- max(element_text), the text that sorts last, so Arabic seen on 3 of 994
  -- samples beat the English most people saw. Element text is page copy the
  -- site published; a typed value can never reach this column (the tracker
  -- refuses to read fields at all — see elementText).
  'elements', (select coalesce(json_agg(json_build_object('chain', e.element_chain, 'n', e.n, 'nLabels', e.n_labels,
      'labels', coalesce(l.labels, '[]'::json)) order by e.n desc, e.element_chain), '[]'::json)
    from (select element_chain, count(*) n, count(distinct txt) n_labels from hl group by 1 order by 2 desc, 1 limit 15) e
    left join (select element_chain, json_agg(json_build_object('text', txt, 'n', k) order by k desc, txt) labels
      from (select element_chain, txt, count(*) k, row_number() over (partition by element_chain order by count(*) desc, txt) rn
        from hl where txt is not null group by 1, 2) x where rn <= 3 group by 1) l using (element_chain)),
  'maxY', (select coalesce(max(y_pct), 100) from hp),
  'n', (select count(*) from hp),
  -- Page-depth points, on ONE scale whatever model the row was captured under.
  -- shot.page_h is the height of the image being drawn on, so it is the only
  -- correct denominator; y_abs maps onto it directly, and a pre-CVL-317 row is
  -- rescaled through its own doc_h. Both kinds are counted separately below so
  -- the page can say how many of its dots are measured and how many inferred.
  -- target_fixed points are LEFT OUT: a sticky header is at every scroll offset
  -- and at no page position, so plotting it smears a stripe down the whole map.
  -- Cells are 1% columns by 16-px rows of the photo, [x %, row centre px, n]
  -- (Heatmaps redesign): whole-percent rows sat ~50 px apart on a 5,064 px page
  -- and drew stripes. Null without a photo: dots on a blank page can't be read.
  -- They add up to pageN. Viewport-only (legacy) rows are counted, not drawn.
  'pageCells', (select case when s.page_h > 0 then json_build_object('rowPx', 16, 'pageH', s.page_h,
      'cells', (select coalesce(json_agg(json_build_array(gx, gy, n) order by gy, gx), '[]'::json)
        from (select round(coalesce(x_pct_doc, x_pct)::numeric, 0)::int gx,
                     (floor(least(y_page * s.page_h / 100, s.page_h - 1) / 16) * 16 + 8)::int gy, count(*) n
          from hp where y_page is not null and not fixed group by 1, 2) g)) end
    from (select (select page_h from shot) page_h) s),
  'pageN', (select count(*) from hp where y_page is not null and not fixed),
  -- Measured in absolute page pixels — cannot have drifted.
  'absN', (select count(*) from hp where y_abs is not null and not fixed),
  -- Rescaled from a percentage taken against the page height at sample time.
  'rescaledN', (select count(*) from hp where y_abs is null and page_y_pct is not null and not fixed),
  -- Viewport-only rows: no page position at all, drawn on the legacy model.
  'legacyN', (select count(*) from hp where page_y_pct is null and y_abs is null),
  -- Samples on chrome that rides with the viewport, excluded from the page map
  -- and from BOTH halves of the fold figure.
  'fixedN', (select count(*) from hp where fixed),
  -- QA-105 (0400): the site's movement reached its daily limit today, so positions stopped recording until tomorrow (UTC).
  -- Only when the range reaches today (Pane 5, #1057 nit): a past range is whole, whatever today's limit did.
  'movement_stopped_today', ($5::date is null or $5::date >= (now() at time zone ${REPORT_TZ})::date)
    and coalesce((select capped from heatmap_site_day where workspace_id = $1 and day = (now() at time zone 'UTC')::date), false),
  'docH', (select mode() within group (order by doc_h) from hp where doc_h is not null),
  -- The first band BELOW the busiest one where attention has fallen under a
  -- fifth of it (null when none has). Bands are 5% of the page: a depth to read.
  'foldDepthPct', (select min(band) from (
      select band, n, max(n) over () peak, first_value(band) over (order by n desc, band) peak_band from (
        select (floor(y_page / 5) * 5)::int band, count(*) n
          from hp where y_page is not null and not fixed group by 1) b) c
    where n * 5 < peak and band > peak_band),
  'prevN', (select case when $4::date is null then null else (select count(*) from heatmap_points
    where workspace_id = $1 and path = $2 and device = $3
      and occurred_at >= ($4::date - ($5::date - $4::date + 1))::timestamp at time zone ${REPORT_TZ}
      and occurred_at < ($4::date)::timestamp at time zone ${REPORT_TZ}
      and received_at >= ($4::date - ($5::date - $4::date + 1))::timestamp at time zone ${REPORT_TZ} - interval '1 day') end),
  -- status/last_error/attempted_at ride along so a page with no picture can say
  -- WHY instead of showing a blank rectangle under a cloud of real dots, which
  -- is the state the owner reported as "clicks show but no page are reflect".
  'screenshot', (select row_to_json(s) from (select storage_path, viewport_w, viewport_h, status,
      full_page, page_h, last_error, consecutive_failures,
      to_char(attempted_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD HH24:MI') attempted_at,
      to_char(captured_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD HH24:MI') captured_at
    from screenshots where workspace_id = $1 and path = $2 and device = $3
    order by captured_at desc nulls last limit 1) s)
) blob`;

// /replays and /replay live in replay-sql.mjs; re-exported for their importers.
export { REPLAYS_SQL, REPLAY_CHUNKS_SQL } from './replay-sql.mjs';

export const TEAM_SQL = `
select json_build_object(
  'members', (select coalesce(json_agg(json_build_object('email', email, 'role', role,
      'since', to_char(created_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD')) order by created_at), '[]'::json)
    from workspace_members where workspace_id = $1),
  'invites', (select coalesce(json_agg(json_build_object('email', email,
      'sent', to_char(created_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD'),
      'accepted', accepted_at is not null) order by created_at desc), '[]'::json)
    from invites where workspace_id = $1)
) blob`;

// The recording/privacy switches, read-only. Read through to_jsonb key lookup
// rather than naming the columns directly: replay_visual_enabled lands with
// migration 0104, and a query that NAMES a column fails at plan time wherever
// that migration has not run yet — a missing key just reads as NULL, which is
// also the honest answer ("off") for a workspace the flag was never set on.
//
// WHETHER ANYTHING IS ACTUALLY RECORDED (Settings redesign, owner 2026-10-05).
// A switch that is on says nothing about the tag, which has to opt in as well, so
// [removed when published: a note that named a real site or a private business detail]
// arrived in the last 7 days, from the stored rows. Replays read the
// (workspace_id, started_at desc) index for both. CVL-397: clicks no longer count
// [removed when published: a note that named a real site or a private business detail]
// limit: 97 refused reads). They read the rollup's `heatmap` grain (stored points by
// occurred_at hour, folded up to rollup_state.heatmap_wm) plus the points received
// since, as /heatmap-pages does (rollup-paths-sql.mjs), so a new site's first clicks
// show before the writer folds them. ponytail: that raw tail is bounded to the last
// hour (the 0213 BRIN), so a missing or reset watermark never scans a site's whole
// history. Points received between the watermark and that hour would be missed, so the
// WEEK is null (Settings leaves the count out) unless the site's rollup is ready and its
// watermark within the hour: never during a rebuild (the watermark is frozen at
// build_as_of), after a reset or the night drain, or before the writer's first pass.
// The last click: the newest of the tail and the newest rollup hour, capped at now
// (occurred_at is the visitor's clock). An hour that spans the report zone's midnight
// (a +05:30 zone) takes its day from that hour's own points, one index probe per page
// and device, as rollup-read.mjs reads such zones raw. The week: the rollup hours from
// the one holding now() - 7 days, plus the tail since then: 7 x 24 h to the hour, as the
// raw count read. An unknown workspace reads as nulls.
export const FLAGS_SQL = `
with tail as (select p.occurred_at from heatmap_points p
    where p.workspace_id = $1 and p.received_at > greatest(
      coalesce((select s.heatmap_wm from rollup_state s where s.workspace_id = $1), '-infinity'), now() - interval '1 hour')),
nh as (select h.hour from rollup_hour h where h.workspace_id = $1 and h.grain = 'heatmap' order by h.hour desc limit 1),
nh_at as (select case
    when to_char((nh.hour at time zone 'UTC') at time zone ${REPORT_TZ}, 'YYYY-MM-DD')
       = to_char(((nh.hour + interval '1 hour' - interval '1 microsecond') at time zone 'UTC') at time zone ${REPORT_TZ}, 'YYYY-MM-DD')
      then nh.hour at time zone 'UTC'
    else coalesce((select max(x.occurred_at) from rollup_hour k cross join lateral (
        select p.occurred_at from heatmap_points p
        where p.workspace_id = $1 and p.path = k.k1 and p.device = k.k2
          and p.occurred_at >= nh.hour at time zone 'UTC' and p.occurred_at < (nh.hour + interval '1 hour') at time zone 'UTC'
        order by p.occurred_at desc limit 1) x
      where k.workspace_id = $1 and k.grain = 'heatmap' and k.hour = nh.hour), nh.hour at time zone 'UTC') end t
  from nh)
select json_build_object(
  'replay',  (to_jsonb(w) ->> 'replay_enabled')::boolean,
  'heatmap', (to_jsonb(w) ->> 'heatmap_enabled')::boolean,
  'visual',  (to_jsonb(w) ->> 'replay_visual_enabled')::boolean,
  'replayLast', (select to_char(r.started_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD') from replay_recordings r
    where r.workspace_id = $1 order by r.started_at desc limit 1),
  'replayWeek', (select count(*)::int from replay_recordings r
    where r.workspace_id = $1 and r.started_at >= now() - interval '7 days'),
  'heatmapLast', (select to_char(least(m.t, now()) at time zone ${REPORT_TZ}, 'YYYY-MM-DD')
    from (select greatest((select max(t.occurred_at) from tail t), (select a.t from nh_at a)) t) m where m.t is not null),
  'heatmapWeek', case when coalesce((select s.status = 'ready' and s.heatmap_wm >= now() - interval '1 hour'
      from rollup_state s where s.workspace_id = $1), false)
    then ((select coalesce(sum(h.n), 0) from rollup_hour h where h.workspace_id = $1 and h.grain = 'heatmap'
      and h.hour >= date_trunc('hour', (now() - interval '7 days') at time zone 'UTC'))
    + (select count(*) from tail t where t.occurred_at >= now() - interval '7 days'))::int end
) blob
from (select 1) one
left join workspaces w on w.id = $1`;

// ---- Funnel builder -------------------------------------------------------
// PostHog-style ordered funnel: unique visitors who did step 1, then step 2
// strictly after their first step-1 moment, and so on. Steps are
// [{event, path?}] — path is a "contains" filter. Optional device
// ('mobile'|'desktop') filters the event pool. The SQL is generated per
// step count; every user value travels as a bind parameter, never as text.
//
// SHAPE, AND WHY IT IS NOT THE OBVIOUS ONE. The first version of this builder
// wrote one MATERIALIZED CTE per step (`s1 … s4`) over a materialized `ev`, and
// it was quadratic in the WORST possible way. A materialized CTE carries no
// statistics, so the planner estimated `rows=1` for every `CTE Scan on ev` and
// chose a nested loop at every step — each step rescanning the whole `ev`
// [removed when published: a note that named a real site or a private business detail]
// event demo workspace (`EXPLAIN (ANALYZE, BUFFERS)`, prod, 2026-08-27):
//
//   30d, pageview /product → add_to_cart → checkout_start → purchase
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
//   30d, pageview → add_to_cart → purchase (no path filter)
//     over 300s — the case that 502'd in production
//
// The cost was `steps x visitors_at_step x events_in_window`, which is why it
// was superlinear in EVENTS and barely moved with step count.
//
// Two changes fix it, and BOTH are needed:
//   1. `ev` is `not materialized`, so it inlines at every reference. Each step
//      then scans `events_v2` with real statistics and can use
//      `(workspace_id, event_key, received_at)` — a step on `add_to_cart`
// [removed when published: a note that named a real site or a private business detail]
//   2. The step chain carries every timestamp forward in ONE relation
//      (`w1 … wN`, `t1 … tN`) with LEFT JOINs, so each `wI` is referenced
//      exactly once and Postgres inlines it too. Real row estimates at every
//      level mean hash joins instead of nested loops, and one pass per step.
//
// THE DATE PREDICATE IS THE THIRD CHANGE, and it is why this one query does
// not read like the rest of this file. Everywhere else the window is written
//   (occurred_at at time zone <zone>)::date between $2 and $3
// which Postgres cannot use statistics for, so it estimated 41 rows where
// 7,080 were coming and chose a nested loop even after the rewrite above.
// Written as a half-open range on the raw column instead, the estimate lands
// (7,497 planned vs 7,080 actual) and every step becomes a Hash Right Join:
// measured on the same 30 days, 3,252ms -> 102ms under EXPLAIN ANALYZE.
//
// The two forms select the same rows. `local_date between a and b` is
// `ts >= midnight(a) and ts < midnight(b + 1)` in that zone, and midnight is
// what `(date)::timestamp at time zone <zone>` resolves to. The zone is the
// [removed when published: a note that named a real site or a private business detail]
// DST in either, so exact by inspection as well as by measurement). For a zone
// the owner picks later (K3) the equivalence holds whenever local midnight
// exists every day; in a zone that springs forward AT midnight (Chile, Cuba,
// Iran historically) the two forms can disagree on one day a year.
//
// The ANSWER IS UNCHANGED, and that is the acceptance test rather than the
// speed: `count(*) filter (where tI is not null)` is the row count of the old
// `sI`, because `tI` is null exactly when the old chain dropped the visitor;
// the medians run over the same population; and `convertedEnd` counts the same
// distinct visitors through a `select distinct` join instead of a
// `count(distinct)` over a nested-loop join. See apps/web/tests/explore-sql.

const EVENT_KEY_RE = /^[a-z0-9_]{1,40}$/i;
/** CVL-388 S16: step 1 "Visited" — every visit Home counts (summary-sql.mjs VISIT), not an event key. */
export const VISIT_STEP = 'visit';
const FUNNEL_DEVICES = ['mobile', 'tablet', 'desktop']; // iPhones sat under tablet until 2026-10-04
// CVL-388 S16: the device words people read. A tablet is a phone (the iPhone-as-tablet history above
// is why); the old three stay accepted as they were.
const DEVICE_GROUPS = { phones: ['mobile', 'tablet'], computers: ['desktop'] };
// CVL-388 S16: a page-group step ("Saw a service page") matches every page sorted as one page type.
// The same 17 as packages/db/src/page-types/types.ts PAGE_TYPES (held equal by
// apps/web/tests/funnel-s16-steps.test.ts). Confirmed and Estimated pages count; a page we are still
// asking the owner about (Needs you, Not sorted) has no type yet, so it matches nothing.
export const FUNNEL_PAGE_TYPES = [
  'home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup', 'contact',
  'booking', 'service', 'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'search', 'other',
];
// CVL-388 S16: a step may also count a few other events ("Got in touch" = contact_click or form_submit).
export const MAX_STEP_OR_KEYS = 4;
// PT16: how a person got in touch, on a contact_click step only. The same list
// as packages/db/src/funnels.ts CONTACT_METHODS and the 0313 check constraint.
const CONTACT_METHODS = ['whatsapp', 'tel', 'mailto', 'sms', 'messenger'];

/** CVL-619: the form events a funnel step may name (form-purpose-sql.mjs FORM_EVENT_KEYS_SQL). */
const FUNNEL_FORM_KEYS = ['form_start', 'form_submit', 'form_abandon'];

/** CVL-821: an event's page as a section reads it: lower case, no query or fragment, no trailing slash. */
const SECTION_OF_EV = `regexp_replace(split_part(split_part(lower(ev.path), '?', 1), '#', 1), '/+$', '')`;
/** The same, of the step's own path ('' when it names no page: "/"). */
const sectionPath = (path) => path.split('?')[0].split('#')[0].toLowerCase().replace(/\/+$/, '');

/** The step chain (vis, ev, the page lists and w1…wN): every count of a funnel and CVL-889 S5's "who stopped" read it. */
function funnelChain(steps, device) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 6) {
    throw new Error('funnel needs 1-6 steps');
  }
  if (device != null && !FUNNEL_DEVICES.includes(device) && !DEVICE_GROUPS[device]) throw new Error('bad device');
  const params = [];
  const preds = [];
  // PT16: `properties` is selected into ev ONLY when a step filters on method,
  // so every funnel without one compiles to the same SQL it always did
  // (apps/web/tests/funnel-method-pt16.test.ts holds that byte for byte).
  let needsProperties = false;
  const pageCtes = [];
  steps.forEach((step, i) => {
    if (!EVENT_KEY_RE.test(step.event ?? '')) throw new Error(`bad event key at step ${i + 1}`);
    // CVL-388 S16 (owner: the same number everywhere): "Visited" is every visit Home counts (vis below), a page
    // view or not. First step only, with nothing to narrow it.
    if (step.event === VISIT_STEP) {
      if (i !== 0 || step.path || step.method != null || step.page_type != null || (step.or ?? []).length) {
        throw new Error(`"visit" is a first step only, at step ${i + 1}`);
      }
      preds.push(null);
      return;
    }
    if (step.path != null && (typeof step.path !== 'string' || step.path.length > 200)) {
      throw new Error(`bad path filter at step ${i + 1}`);
    }
    // CVL-821 (owner, 7 Nov): a section is the page P or any page under P/, read as a suggestion's section is counted
    // (packages/db autoconfig.ts candidatePeople). It names a page, so "/" and no path are refused.
    const section = step.match == null ? null : step.match === 'section' && step.path ? sectionPath(step.path) : '';
    if (section === '') throw new Error(`bad path match at step ${i + 1}`);
    const orKeys = step.or ?? [];
    if (!Array.isArray(orKeys) || orKeys.length > MAX_STEP_OR_KEYS || !orKeys.every((k) => EVENT_KEY_RE.test(k ?? ''))) {
      throw new Error(`bad extra events at step ${i + 1}`);
    }
    let where;
    if (orKeys.length > 0) {
      params.push([...new Set([step.event, ...orKeys])]);
      where = `ev.event_key = any($${3 + params.length}::text[])`;
    } else {
      params.push(step.event);
      where = `ev.event_key = $${3 + params.length}`; // after ws, from, to
    }
    // CVL-619: a form step counts only the forms CVL-403 counts (named Contact, Lead or Sign-up); a log-in, an unnamed
    // form or an event with no fingerprint is not that step. Read-time, as every other report reads forms.
    if ([step.event, ...orKeys].some((k) => FUNNEL_FORM_KEYS.includes(k))) {
      where += ` and not ${notAFormEvent('ev')}`;
      needsProperties = true;
    }
    if (step.page_type != null) {
      // The page list is read once, so the path → page-type key is computed per distinct page, never per event.
      // CVL-863 A7 (pt2): from session_paths (0407: one row per visit and raw page-view path, as events_v2.path holds
      // it, written by ingest in the visit's own write), for the window's visits, on its primary key. It was the
      // [removed when published: a note that named a real site or a private business detail]
      // [removed when published: a note that named a real site or a private business detail]
      // The list only filters ev, so a page too many changes no count; a page missing would undercount. Ingest keeps
      // no row for an empty path, whose key is "/", so '' is always offered (`union`, which also keeps each page once).
      // A page view whose visit write failed has no row (best-effort): THE LIMIT in
      // .archive/web/tests/863-funnel-page-list.test.ts, which checks the list against what the ingest route stores.
      if (step.event !== 'pageview' || orKeys.length > 0 || step.path || !FUNNEL_PAGE_TYPES.includes(step.page_type)) {
        throw new Error(`bad page type at step ${i + 1}`);
      }
      params.push(step.page_type);
      pageCtes.push(`pt${i + 1} as materialized (select p.path from (select sp.path from session_paths sp
      where sp.workspace_id = $1 and sp.session_id in (select session_id from vis) union select '') p
    join page_types t on t.workspace_id = $1 and t.path_key = public.cvl_page_path_key(p.path)
      and t.type = $${3 + params.length} and t.status in ('confirmed', 'estimated'))`);
      where += ` and ev.path in (select path from pt${i + 1})`;
    }
    if (section) {
      params.push(section);
      const p = `$${3 + params.length}`;
      where += ` and (${SECTION_OF_EV} = ${p} or starts_with(${SECTION_OF_EV}, ${p} || '/'))`;
    } else if (step.path) {
      params.push(`%${step.path}%`);
      where += ` and ev.path like $${3 + params.length}`;
    }
    if (step.method != null) {
      if (step.event !== 'contact_click' || !CONTACT_METHODS.includes(step.method)) {
        throw new Error(`bad method filter at step ${i + 1}`);
      }
      params.push(step.method);
      where += ` and ev.properties->>'method' = $${3 + params.length}`;
      needsProperties = true;
    }
    preds.push(where);
  });
  // A PERSON'S DEVICE IS THE ONE THEY USED FOR STEP 1 (Funnels redesign, app
  // audit 2026-09-30). The filter used to sit on every event of every step, so
  // a later step stored without a device — the Shopify pixel's add_to_cart on
  // [removed when published: a note that named a real site or a private business detail]
  // finished"). Only step 1's events are filtered; later steps follow the person.
  const visitFirst = preds[0] === null;
  // A visit's device is the one it started on (sessions.entry_device), as step 1's device is for a person.
  const deviceCol = visitFirst ? 'vis.entry_device' : 'ev.device_type';
  let deviceWhere = 'true';
  if (DEVICE_GROUPS[device]) {
    params.push(DEVICE_GROUPS[device]);
    deviceWhere = `${deviceCol} = any($${3 + params.length}::text[])`;
  } else if (device != null) {
    params.push(device);
    deviceWhere = `${deviceCol} = $${3 + params.length}`;
  }
  if (!visitFirst && device != null) preds[0] += ` and ${deviceWhere}`;
  // CVL-863 A7 (F2): ev holds only the event keys the steps name (a page-type step's page views among them), so a big
  // site's page list no longer rides a scan of every event of three days (34.4 of 42.2 s on prod, 11 Nov). No count
  // moves: every step and page list reads ev by one of these keys. The day of received_at slack below stays.
  // ponytail: written as literals, not a param, so every saved funnel's params (and PT16's golden) stay as they are;
  // each key already passed EVENT_KEY_RE ([a-z0-9_] only) above.
  const evKeys = `array[${[...new Set(steps.flatMap((s) => (s.event === VISIT_STEP ? [] : [s.event, ...(s.or ?? [])])))]
    .map((k) => `'${k}'`).join(', ')}]::text[]`;
  const n = steps.length;
  // VISITS, NOT PEOPLE (owner, CVL-388 S16/S17, 2026-10-18): each visit's own journey is a funnel, as in
  // Shopify. A visit belongs to the day it STARTED (sessions.started_at, as on Home and Traffic, S6-1):
  // its later steps count even past midnight (up to a day), and the next day never counts it again, so a
  // window is exactly the sum of its days and S17's funnel_daily adds up. Events received more than a day
  // after that (an offline queue) are left out, so an old day's count reads only its own few days of
  // arrivals. A journey split across two visits is not joined, and the page says so. An event with no
  // visit (a Shopify draft-order purchase, cvl_unstitched) belongs to no journey and is left out.
  // w1 holds one row per visit that did step 1, with t1 = its first step-1
  // moment. Every later wI adds tI to that SAME row with a LEFT JOIN, so a
  // visitor who fell out keeps their row with a null tI — which is what makes
  // every count, median and the converted tally readable off one relation.
  const ctes = [
    ...pageCtes,
    visitFirst
      ? `w1 as (select vis.session_id, vis.started_at t1 from vis where ${deviceWhere})`
      : `w1 as (select ev.session_id, min(ev.occurred_at) t1 from ev where ${preds[0]} group by 1)`,
  ];
  // A LANDING VISIT COUNTS (CVL-388 S16). A later step may match the very moment of the step before when
  // the two can never match the same event, or when the later step only NARROWS a plain one (any page →
  // a service page: someone whose first page IS a service page saw one). Otherwise — the same event again,
  // or a step as broad as the one before — it must come strictly after, or one event would fill two steps.
  const keysOf = (s) => [s.event, ...(s.or ?? [])];
  const filtered = (s) => Boolean(s.path || s.method || s.page_type);
  const sameMomentOk = (prev, next) =>
    !keysOf(next).some((k) => keysOf(prev).includes(k)) || (!filtered(prev) && filtered(next));
  for (let i = 1; i < n; i++) {
    const after = sameMomentOk(steps[i - 1], steps[i]) ? '>=' : '>';
    const prev = `w${i}`;
    const carried = Array.from({ length: i }, (_, k) => `${prev}.t${k + 1}`).join(', ');
    const groupBy = Array.from({ length: i + 1 }, (_, k) => k + 1).join(', ');
    ctes.push(
      `w${i + 1} as (select ${prev}.session_id, ${carried}, min(ev.occurred_at) t${i + 1}\n` +
        `    from ${prev} left join ev on ev.session_id = ${prev}.session_id\n` +
        // After "Visited", any event of the visit is in it: a landing page view can be stamped a few seconds before
        // [removed when published: a note that named a real site or a private business detail]
        `      and ${preds[i]}${i === 1 && visitFirst ? '' : ` and ev.occurred_at ${after} ${prev}.t${i}`}\n` +
        `    group by ${groupBy})`,
    );
  }
  return { head: `
with vis as materialized (select session_id, started_at, entry_device from sessions
    where workspace_id = $1 and not is_internal and ${VISIT}
    and started_at >= ($2::date)::timestamp at time zone ${REPORT_TZ}
    and started_at < ($3::date + 1)::timestamp at time zone ${REPORT_TZ}),
ev as not materialized (select session_id, event_key, path, occurred_at, device_type${needsProperties ? ', properties' : ''} from events_v2
    where workspace_id = $1 and not is_internal and session_id in (select session_id from vis)
    and event_key = any(${evKeys})
    and occurred_at >= ($2::date)::timestamp at time zone ${REPORT_TZ}
    and occurred_at < ($3::date + 2)::timestamp at time zone ${REPORT_TZ}
    and received_at >= ($2::date)::timestamp at time zone ${REPORT_TZ} - interval '5 minutes'
    and received_at < ($3::date + 3)::timestamp at time zone ${REPORT_TZ}),
${ctes.join(',\n')}`, params, n };
}

export function buildFunnelSql(steps, device) {
  const { head, params, n } = funnelChain(steps, device);
  // The converted visits, once, as a set of visit ids — joined rather
  // than probed per row. The old form ran a correlated seq scan of `sessions`
  // [removed when published: a note that named a real site or a private business detail]
  const conv = `conv as (select ss.session_id from sessions ss
    where ss.workspace_id = $1 and ss.converted and not ss.is_internal
      and ss.started_at >= ($2::date)::timestamp at time zone ${REPORT_TZ}
      and ss.started_at < ($3::date + 1)::timestamp at time zone ${REPORT_TZ})`;
  const counts = steps.map((_, i) => `count(*) filter (where t${i + 1} is not null)`).join(', ');
  // Per-step median seconds from the per-visitor first-moment of each step:
  // element i = median of (t_{i+1} - t_i) over the visitors who reached step
  // i+1. The FILTER is the old `join s{i}` — same population, stated rather
  // than implied.
  const medians = steps
    .map((_, i) =>
      i === 0
        ? 'null'
        : `percentile_cont(0.5) within group (order by greatest(extract(epoch from (t${i + 1} - t${i})), 0))
      filter (where t${i + 1} is not null)`,
    )
    .join(', ');
  const last = `w${n}`;
  const sql = `${head},
${conv}
select json_build_object(
  'steps', json_build_array(${counts}),
  'medianSeconds', json_build_array(${medians}),
  'convertedEnd', count(*) filter (where t${n} is not null and c.session_id is not null)
) blob
from ${last} left join conv c on c.session_id = ${last}.session_id`;
  return { sql, stepParams: params };
}

/**
 * CVL-889 S5, "Who stopped here?": the ids of the visits that reached step `at` (1-based) and not step `at + 1`, by
 * the funnel's own chain, so the set is exactly the funnel's "Did not go on" at that step: in order, the same step
 * rules, step 1's device, Home's people. The chain stops at step `at + 1` (a step only ever reads the ones before it).
 * The whole funnel is checked first, as /funnel checks it. Params as buildFunnelSql's: $1 ws, $2 and $3 the days.
 */
export function buildFunnelStoppedSql(steps, device, at) {
  buildFunnelSql(steps, device); // throws on a funnel /funnel would refuse
  if (!Number.isInteger(at) || at < 1 || at >= steps.length) throw new Error('bad stop step');
  const { head, params } = funnelChain(steps.slice(0, at + 1), device);
  return { sql: `${head}
select session_id from w${at + 1} where t${at} is not null and t${at + 1} is null`, stepParams: params };
}

/**
 * HEATMAP_SIGNAL_SQL — one aggregate row per workspace for the insight engine.
 *
 * Requested by the rules lane, which found heatmap insights blocked at the
 * PAYLOAD rather than at the rule catalogue: `RawWindow` had no heatmap field
 * and the only existing query was per page AND per device, which would have
 * meant N x 2 round trips per workspace per run.
 *
 * So this is deliberately NOT the 1% grid. The grid is a rendering payload,
 * far too large to carry into a weekly job. What a rule can actually reason
 * about is: which pages get attention, how deep that attention goes, and what
 * it lands on. Bounded to $3 pages, ten element labels each, one query.
 *
 * `attentionDepthPct` is the first 5% band below the busiest one where activity
 * falls under a fifth of it (null when none does). It is a READING, not a fold line: pointer samples are not
 * clicks, so this says where people stopped moving, not where they stopped
 * looking. Points on fixed chrome are excluded from it and from the totals,
 * because a sticky header has no page position to be deep at.
 *
 * `absN` / `rescaledN` / `legacyN` ARE PART OF THE DEPTH FIGURE, not extra
 * detail beside it. `attentionDepthPct` and `deepestPct` are computed over
 * `y_page`, which is absolute page pixels for a row captured after CVL-317 and
 * a percentage rescaled through that row's OWN doc_h for anything older. Those
 * are not the same quality of evidence, and a depth sentence that does not say
 * how much of it was measured is a sentence presenting inference as
 * measurement. The rules lane asked for them and, until they existed,
 * correctly refused to write a depth rule at all. The definitions are byte-for-
 * byte the panel's (HEATMAP_SQL above) — a page must not be able to be
 * "900 measured" here and something else on the screen the owner is looking at.
 */
/*
 * CVL-846 S9: each figure below is ONE grouped pass over the top pages' points (hpt), not a subquery per page per
 * [removed when published: a note that named a real site or a private business detail]
 * points a week) that ran past insight-weekly's statement timeout and the site was skipped. Same figures, same
 * definitions (apps/web/tests/heatmap-signal-one-pass.test.ts holds the old statement as the parity oracle). A page
 * matches its points on path = and device = as before, so a page with a null path or device gets the empty figures
 * it got then (0 counts, null depth, no elements).
 *
 * CVL-846 S9 (b), 9 Nov: the site's points are no longer read wide. The page ranking (`top`) keeps only path, device and
 * a count; the wide columns are read for the top pages alone, each by (workspace_id, path, device, occurred_at), the
 * index idx_heatmap_points_ws_path. Before, `hp` took every column of every point in the window through the
 * [removed when published: a note that named a real site or a private business detail]
 *
 * [removed when published: a note that named a real site or a private business detail]
 * index leads on (workspace_id, occurred_at). Both reads now also carry received_at >= $2 - HEATMAP_RECEIVED_SLACK, which
 * the BRIN on received_at (0213, correlation 0.99996) turns into a read of the window's own blocks. Its cost stays at
 * a week of points as retention grows to 90 days. Heatmap ingest does not clamp occurred_at
 * [removed when published: a note that named a real site or a private business detail]
 * received in the 7 days to 10 Nov 02:58Z (3,735 past an hour, the worst 365 days ahead), a loss Orch accepted (10 Nov):
 * they are bad-clock future stamps. The same predicate is on both reads,
 * so a page's count and its figures describe the same points.
 */
export const HEATMAP_RECEIVED_SLACK = '1 day';
export const HEATMAP_SIGNAL_SQL = `
with top as (select h.path, h.device, count(*) n from heatmap_points h
  where h.workspace_id = $1 and h.occurred_at >= $2::timestamptz and not coalesce(h.target_fixed, false)
    and h.received_at >= $2::timestamptz - interval '${HEATMAP_RECEIVED_SLACK}'
  group by 1, 2 order by 3 desc, 1, 2 limit $3),
hpt as materialized (select t.path, t.device, h.element_chain, h.element_text, h.y_abs, h.page_y_pct,
    coalesce(h.target_fixed, false) fixed,
    case when h.y_abs is not null and h.doc_h > 0
           then least(100, greatest(0, h.y_abs::numeric * 100 / h.doc_h))
         when h.page_y_pct is not null then h.page_y_pct::numeric
         else null end y_page
  from top t cross join lateral (select * from heatmap_points h
    where h.workspace_id = $1 and h.path = t.path and h.device = t.device and h.occurred_at >= $2::timestamptz
      and h.received_at >= $2::timestamptz - interval '${HEATMAP_RECEIVED_SLACK}'
    -- offset 0 keeps the planner from flattening this into one join over the whole window: each top page is its own
    -- index read.
    offset 0) h),
fig as (select path, device,
    round(max(y_page) filter (where not fixed)) deepest,
    round(100.0 * count(*) filter (where fixed) / greatest(count(*), 1)) fixed_share,
    -- Measured in absolute page pixels — cannot have drifted.
    count(*) filter (where y_abs is not null and not fixed) abs_n,
    -- Rescaled from a percentage taken against the page height at sample time.
    count(*) filter (where y_abs is null and page_y_pct is not null and not fixed) rescaled_n,
    -- Viewport-only rows: no page position at all, so no depth to report. NOT
    -- filtered on target_fixed — a row with neither coordinate has no page
    -- position whether it sat on chrome or not, exactly as the panel counts it.
    count(*) filter (where page_y_pct is null and y_abs is null) legacy_n
  from hpt group by 1, 2),
band as (select path, device, (floor(y_page / 5) * 5)::int band, count(*) n from hpt
  where y_page is not null and not fixed group by 1, 2, 3),
depth as (select path, device, min(band) depth from (
    select path, device, band, n, max(n) over (partition by path, device) peak,
      first_value(band) over (partition by path, device order by n desc, band) peak_band from band) c
  where n * 5 < peak and band > peak_band group by 1, 2),
el as (select path, device, chain, txt, n from (
    select path, device, element_chain chain, max(element_text) txt, count(*) n,
      row_number() over (partition by path, device order by count(*) desc, element_chain) rn
    from hpt where not fixed and element_chain is not null group by 1, 2, 3) r where rn <= 10)
select json_build_object('pages', coalesce(json_agg(json_build_object(
    'path', t.path,
    'device', t.device,
    'points', t.n,
    'attentionDepthPct', d.depth,
    'deepestPct', f.deepest,
    'fixedShare', coalesce(f.fixed_share, 0),
    'absN', coalesce(f.abs_n, 0),
    'rescaledN', coalesce(f.rescaled_n, 0),
    'legacyN', coalesce(f.legacy_n, 0),
    -- OBS-20. element_text is the innerText of whatever sat under the pointer,
    -- so a wrapping <div> carries its entire paragraph, newlines and runs of
    -- spaces included — and the cold-CTA finding quotes this straight into a
    -- sentence. Collapsed to one line and capped at 90 characters, the same cap
    -- the friction path has used since live-sql.mjs, with a marker so a cut
    -- label is not read as the whole label. [[:space:]] rather than \\s because
    -- this is a JS template literal and a lone backslash-s would not survive it.
    'topElements', (select coalesce(json_agg(json_build_object(
        'chain', chain,
        'text', case when length(label) > 90 then left(label, 89) || '…' else label end,
        'share', share) order by share desc, chain), '[]'::json)
      from (select chain, round(100.0 * n / greatest(t.n, 1)) share,
              nullif(btrim(regexp_replace(txt, '[[:space:]]+', ' ', 'g')), '') label
            from el where el.path = t.path and el.device = t.device) x)
  ) order by t.n desc, t.path, t.device), '[]'::json)) blob
from top t
  left join fig f on f.path = t.path and f.device = t.device
  left join depth d on d.path = t.path and d.device = t.device`;
