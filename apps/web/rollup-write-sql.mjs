// Daily rollups: what the writer runs (scripts/rollup-cron.ts → rollup-writer.mjs).
// ROLLUPS-DESIGN.md §2. Every statement takes $1 = workspace; a slice takes $2 = lo
// and $3 = hi and applies exactly the rows received in (lo, hi].
//
// INCREMENT DISCIPLINE (rollup_hour, events): a slice upsert-ADDS n and m, merges
// the sketches (D1) and keeps the newest rows. Grains whose value depends on a
// session's OTHER events — page moves, and dead clicks a response answers — add
// contribution(received by hi) minus contribution(received by lo) for every
// session the slice touched, so a late pageview or a late answer corrects the
// day it belongs to (rollup-core-sql.mjs). Friction samples are re-derived for
// the keys that changed.
//
// DAY-REPLACE DISCIPLINE (rollup_session_hour and the engaged grains, sessions):
// [removed when published: a note that named a real site or a private business detail]
// again whenever a slice carries an event of one of its sessions.
import { CHANNEL_THIS_VISIT, ERRORS_HOME_VISIT, ROLLUP_V388, ROLLUP_V389 } from './rollup-flag.mjs';
import { CAME_BACK, CLICK_SEEN, eventChannelCol } from './channel-sql.mjs';
import { DAY_GRAINS, EVENT_GRAINS } from './rollup-v389-grains.mjs';
import {
  DAY_BUCKET,
  HOUR_BUCKET,
  ROLLUP_KEEP_DAYS,
  ROLLUP_TZ,
  SKETCH_K,
  VERY_SLOW,
  aiTag,
  dayStart,
  engagedBucket,
  epochUs as T,
  excEnvOf,
  frictionCounted,
  frictionDeltaCtes,
  deadClickNavigates,
  inpOldOf,
  keysCte,
  keysOf,
  localDay,
  moveDeltaCtes,
  overOf,
  sketchAgg,
  sketchHash,
  sketchMerge,
  slowLoadJson,
  slowSplitOf,
  vitalBucket,
  vitalsOf,
} from './rollup-core-sql.mjs';

const ids = (h) => sketchAgg(h).join(', ');
const NO_IDS = 'null::bigint[], false';
const VISITORS = ids(sketchHash('visitor_id'));
const SESSIONS = ids(`case when session_id is not null then ${sketchHash('session_id')} end`);
const SLOW_VISITS = ids(`case when session_id is not null and ${VERY_SLOW} then ${sketchHash('session_id')} end`);

/**
 * K1 (SPEED-SCALE-BUILD.md; master plan 5.1): every statement below is rendered twice — for the daily tables
 * [removed when published: a note that named a real site or a private business detail]
 * steps of the writer apply in the same transactions, so the two can never drift apart (rollup-hourly-k1 test).
 * `B` buckets time (rollup-core-sql.mjs DAY_BUCKET / HOUR_BUCKET); `TT` names the tables, the bucket column and
 * the two range predicates the day-replace and the prune use. Two things differ by design in the hourly tables:
 * a page move's span is in hours, and a click's is_returning means "the visitor was first seen before this hour".
 */
function build(B, TT, byCountry = false, v389 = false) {
  // CVL-388 (byCountry = the V388 rule): S6 every session set also groups by country, S5 likely bots out and dead
  // swipes counted as stuck clicks. Off, the text is the old rule exactly.
  const co = byCountry ? 'country, ' : '';
  // FLIP 2 (rollup-v389-grains.mjs): what a flip-2 grain may use, and the day-replace grains it adds. With v389 off
  // the list is the three it always was, so every statement's text (and rule version) is unchanged.
  const ctx389 = { SESSIONS, VISITORS, NO_IDS, co };
  const dayGrains = ['engaged_bucket', 'engaged_value', 'conv_visitors', ...(v389 ? DAY_GRAINS.flatMap((g) => g.grains ?? [g.grain]) : [])]
    .map((g) => `'${g}'`).join(', ');
/**
 * The slice's own events, received in (lo, hi], by (workspace_id, received_at) (0304's index), in heap order.
 * Not the key skip scan (F9, before 0304): the slice is every event of the site in the window, which the key
 * [removed when published: a note that named a real site or a private business detail]
 * 157 ms → 5 ms, a rebuild's one-day slice 67.7 s → 9.6 s.
 */
const SLICE = `s as materialized (select e.event_id, e.event_key k, e.visitor_id, e.session_id, e.path, e.occurred_at, e.country,
    e.device_type, e.channel_type, e.stage_id, e.issue_fingerprint fp, e.properties, ${B.of('e.occurred_at')} d
  from events_v2 e where e.workspace_id = $1
    and e.received_at > $2::timestamptz and e.received_at <= $3::timestamptz and not e.is_internal)`;

/** The slice's own read alone — what the EXPLAIN-shape test plans (events-partition-pruning.test.ts). */
const SLICE_READ_SQL = `with recursive ${SLICE} select count(*)::int n from s`;

const vitals = vitalsOf('s');
const SLOW = `s.k = 'web_vitals' and s.path is not null and ${VERY_SLOW}`;

/** Upsert-add every additive grain of one slice, the move and friction deltas included. */
const EVENT_SLICE_SQL = `with recursive ${SLICE},
${frictionDeltaCtes('fd', '$2::timestamptz', '$3::timestamptz', B, byCountry)},
${moveDeltaCtes('md', '$2::timestamptz', '$3::timestamptz', B)},
add as (
  select 'key' grain, d, k k1, null k2, null k3, count(*) n, 0::bigint m, null::bigint[] ids, false cut, null::jsonb latest
    from s group by d, k
  -- Forms S1b: form events by the tag's form fingerprint, so a report can leave out a form the registry
  -- names as not a form (form-purpose-sql.mjs) at read time.
  union all select 'form', d, k, s.properties->>'form_sig', null, count(*), 0, null::bigint[], false, null::jsonb
    from s where k in ('form_start', 'form_submit', 'form_abandon') and s.properties ? 'form_sig' group by d, k, s.properties->>'form_sig'
  -- path and country leave bot reports out (fix batch 2026-10-10): Home's pages and
  -- countries tables count people, as SUMMARY_SQL does. A bot report is never a pageview,
  -- so path's m (what /paths reads) is unchanged.
  union all select 'path', d, path, null, null, count(*), count(*) filter (where k = 'pageview'), ${VISITORS}, null
    from s where k <> 'bot_filtered' group by d, path
  union all select 'country', d, coalesce(country, 'unknown'), null, null, count(*), 0, ${VISITORS}, null
    from s where k <> 'bot_filtered' group by 2, 3
  union all select 'stage', d, stage_id::text, null, null, count(*), 0, ${SESSIONS}, null from s where stage_id is not null group by d, stage_id
  union all select 'scroll', d, ((properties->>'depth')::int)::text, null, null, count(*), 0, ${NO_IDS}, null
    from s where k = 'scroll' group by 2, 3
  union all select 'contact', d, coalesce(properties->>'method', 'other'), path, null, count(*), 0, ${NO_IDS}, null
    from s where k = 'contact_click' group by 2, 3, 4
  union all select 'outbound', d, properties->>'href', path, null, count(*), 0, ${NO_IDS}, null
    from s where k = 'outbound_click' group by 2, 3, 4
  union all select 'vital_bucket', s.d, vm.m, ${vitalBucket('vm.m', `(s.properties->>vm.m)::numeric`)}::text, null, count(*), 0, ${NO_IDS}, null
    from s cross join lateral ${vitals} vm where s.k = 'web_vitals' group by 2, 3, 4
  union all select 'vital_value', s.d, vm.m, ${vitalBucket('vm.m', `(s.properties->>vm.m)::numeric`)}::text,
      ((s.properties->>vm.m)::numeric)::text, count(*), 0, ${NO_IDS}, null
    from s cross join lateral ${vitals} vm where s.k = 'web_vitals' and s.properties->>vm.m is not null group by 2, 3, 4, 5
  union all select 'vital_page', s.d, s.path, null, null, count(*), count(*) filter (where ${VERY_SLOW}), ${SLOW_VISITS},
      to_jsonb((array_agg(${slowLoadJson('s')} order by s.occurred_at desc, s.session_id, s.event_id)
        filter (where ${VERY_SLOW}))[1:5])
    from s where s.k = 'web_vitals' and s.path is not null group by 2, 3
  union all select 'vital_visit', d, null, null, null, count(*), count(*) filter (where ${VERY_SLOW}), ${SESSIONS}, null
    from s where k = 'web_vitals' group by d
  union all select 'inp_old', s.d, null, null, null, count(*), 0, ${NO_IDS}, null
    from s where s.k = 'web_vitals' and ${inpOldOf('s')} group by s.d
  union all select 'slow_split', s.d, s.path, x.dim, x.val, count(*), 0, ${NO_IDS}, null
    from s cross join lateral ${slowSplitOf('s')} x(dim, val) where ${SLOW} group by 2, 3, 4, 5
  union all select 'slow_over', s.d, s.path, o.name, null, count(*), 0, ${NO_IDS}, null
    from s cross join lateral ${overOf('s')} o(name, over) where ${SLOW} and o.over group by 2, 3, 4
  union all select 'res', d, coalesce(fp, properties->>'url'), properties->>'url', (fp is not null)::text, count(*), 0, ${SESSIONS}, null
    from s where k = 'resource_error' and (fp is null or fp not like 'own:%') group by 2, 3, 4, 5
  union all select 'res_path', d, properties->>'url', nullif(properties->>'path', ''), null, count(*), 0, ${NO_IDS}, null
    from s where k = 'resource_error' and properties->>'url' is not null and nullif(properties->>'path', '') is not null group by 2, 3, 4
  union all select 'exc', d, properties->>'message', fp, null, count(*), 0, ${NO_IDS}, null
    from s where k = 'exception' and (fp is null or fp not like 'own:%') group by 2, 3, 4
  union all select 'exc_env', s.d, s.properties->>'message', x.dim, x.val, count(*), 0, ${NO_IDS}, null
    from s cross join lateral ${excEnvOf('s')} x(dim, val) where s.k = 'exception' group by 2, 3, 4, 5
  union all select 'own_crash', d, fp, null, null, count(*), 0, ${SESSIONS}, null
    from s where k = 'exception' and fp is not null and session_id is not null group by d, fp
  union all select 'friction', d, event_key, path, coalesce(device_type, 'unknown'), sum(delta), 0, ${NO_IDS}, null
    from fd where delta <> 0 group by 2, 3, 4, 5
  union all select 'friction_country', d, event_key, path, coalesce(country, 'unknown'), sum(delta), 0, ${NO_IDS}, null
    from fd where delta <> 0 group by 2, 3, 4, 5
  union all select 'move', d, path, nxt, span::text, n, 0, ${NO_IDS}, null from md${v389 ? EVENT_GRAINS.map((g) => `
  ${g(ctx389)}`).join('') : ''})
insert into ${TT.events} as t (workspace_id, grain, ${TT.col}, k1, k2, k3, n, m, ids, ids_cut, latest)
select $1, grain, d, k1, k2, k3, n, m, ids, cut, latest from add
on conflict (workspace_id, grain, ${TT.col}, k1, k2, k3) do update set
  n = t.n + excluded.n, m = t.m + excluded.m,
  ids = ${sketchMerge('t.ids', 'excluded.ids', SKETCH_K)[0]},
  ids_cut = ${sketchMerge('t.ids', 'excluded.ids', SKETCH_K, 't.ids_cut', 'excluded.ids_cut')[1]},
  latest = case when excluded.latest is null then t.latest when t.latest is null then excluded.latest
    else (select jsonb_agg(x order by (x->>'t')::bigint desc, x->>'s', (x->>'id')::uuid)
      from (select x from jsonb_array_elements(t.latest || excluded.latest) x
        order by (x->>'t')::bigint desc, x->>'s', (x->>'id')::uuid limit 5) z) end`;

/**
 * Re-derive the friction samples of every (day, kind, page) whose count the slice changed:
 * the newest 10 with a visit (samples) and the newest 3 with text (sampleText), among the
 * events that count once everything received by hi is in (R4: newest 10 per day).
 */
const FRICTION_SAMPLES_SQL = `with ${frictionDeltaCtes('fd', '$2::timestamptz', '$3::timestamptz', B, byCountry)},
aff as (select distinct d, event_key k, path from fd where delta <> 0),
cand as (select a.d, a.k, a.path, f.event_id, f.session_id, f.occurred_at,
    left(f.properties->'elements'->0->>'text', 90) el
  from aff a cross join lateral (select * from events_v2 f where f.workspace_id = $1 and ${byCountry ? "f.event_key = any(case when a.k = 'dead_click' then array['dead_click', 'dead_swipe'] else array[a.k] end)" : 'f.event_key = a.k'}
      and not f.is_internal and f.path is not distinct from a.path
      and f.received_at <= $3::timestamptz and f.received_at >= ${B.start('a.d')} - interval '5 minutes'
      and f.occurred_at >= ${B.start('a.d')} and f.occurred_at < ${B.next('a.d')}
      -- [removed when published: a note that named a real site or a private business detail]
      -- slice), drives from events_v2 by received_at <= hi alone and runs frictionCounted on the site's whole history:
      -- [removed when published: a note that named a real site or a private business detail]
      -- [removed when published: a note that named a real site or a private business detail]
      offset 0) f
  where ${frictionCounted('f', '$3::timestamptz', byCountry)}
    and not (f.event_key = 'dead_click' and ${deadClickNavigates('f')}))
insert into ${TT.events} as t (workspace_id, grain, ${TT.col}, k1, k2, k3, latest)
select $1, 'friction_sample', a.d, a.k, a.path, null, jsonb_build_object(
    'samples', coalesce((select jsonb_agg(x order by (x->>'t')::bigint desc, (x->>'id')::uuid) from (
        select jsonb_build_object('t', ${T('c.occurred_at')}, 'id', c.event_id, 's', c.session_id, 'el', c.el) x from cand c
        where c.d = a.d and c.k = a.k and c.path is not distinct from a.path and c.session_id is not null
        order by c.occurred_at desc, c.event_id limit 10) z), '[]'::jsonb),
    'texts', coalesce((select jsonb_agg(x order by (x->>'t')::bigint desc, (x->>'id')::uuid) from (
        select jsonb_build_object('t', ${T('c.occurred_at')}, 'id', c.event_id, 'tx', c.el) x from cand c
        where c.d = a.d and c.k = a.k and c.path is not distinct from a.path and c.el is not null
        order by c.occurred_at desc, c.event_id limit 3) z), '[]'::jsonb))
from aff a
on conflict (workspace_id, grain, ${TT.col}, k1, k2, k3) do update set latest = excluded.latest`;


// CVL-340: visits only (is_visit). CVL-388 S5 (flag on): likely bots stay out of every baseline.
// CVL-484 (CVL_CHANNEL_THIS_VISIT): a visit that came from no channel of its own this time (CAME_BACK) is stored as
// direct, so channelOf answers what ENTRY_CHANNEL answers on raw. Off, the text is the old one (no rebuild).
const SESS_CHANNEL = CHANNEL_THIS_VISIT
  ? `case when ${CAME_BACK} then 'direct' else entry_channel end entry_channel, (not ${CAME_BACK} and ${aiTag('entry_utm_source')}) ai_tag`
  : `entry_channel, ${aiTag('entry_utm_source')} ai_tag`;
const SESS_SRC = `select ${B.of('started_at')} d, ${SESS_CHANNEL}, entry_device,
    (${CLICK_SEEN}) has_click, entry_utm_source, entry_utm_campaign, entry_path, exit_path,
    converted, crashed, engaged_ms, visitor_id, session_id${byCountry ? ', country' : ''}
  from sessions where workspace_id = $1 and not is_internal and is_visit${byCountry ? ' and not likely_bot' : ''}
    and started_at >= ${dayStart('$2::date + 1')} and started_at < ${dayStart('$3::date + 1')}`;

/** Day-replace, step 1: forget the days in ($2, $3]. Two statements, run in one transaction. */
const SESSION_DAYS_CLEAR_SQL = [
  `delete from ${TT.sessions} where workspace_id = $1 and ${TT.days}`,
  `delete from ${TT.events} where workspace_id = $1 and grain in (${dayGrains})
     and ${TT.days}`,
];

/** Day-replace, step 2: the session grains of the days in ($2, $3], by GROUPING SETS. */
const SESSION_DAYS_SQL = `with src as (${SESS_SRC}),
g as (select d, ${co}entry_channel, ai_tag, entry_device, has_click, entry_utm_source, entry_utm_campaign, entry_path, exit_path,
    grouping(entry_channel) gc, grouping(entry_utm_source) gu, grouping(entry_path) ge, grouping(exit_path) gx,
    count(*) sessions, count(*) filter (where converted) conversions, count(*) filter (where crashed) crashed,
    count(*) filter (where engaged_ms > 0) engaged_pos, coalesce(sum(engaged_ms), 0) engaged_sum, count(engaged_ms) engaged_cnt,
    count(*) filter (where entry_utm_source is not null) utm_tagged,
    ${sketchAgg(sketchHash('visitor_id')).join(' vis_ids, ')} vis_cut,
    ${sketchAgg(`case when crashed then ${sketchHash('session_id')} end`).join(' crash_ids, ')} crash_cut
  from src group by grouping sets ((d, ${co}entry_channel, ai_tag, entry_device, has_click), (d, ${co}entry_utm_source, entry_utm_campaign),
    (d, ${co}entry_path, entry_device), (d, ${co}exit_path), (d${byCountry ? ', country' : ''})))
insert into ${TT.sessions} (workspace_id, ${TT.col}, grain, entry_channel, ai_tag, device, has_click, utm_source, utm_campaign,
  path, ${co}sessions, conversions, crashed, engaged_pos, engaged_sum, engaged_cnt, utm_tagged, ids, ids_cut)
select $1, d, case when gc = 0 then 'channel' when gu = 0 then 'utm' when ge = 0 then 'entry' when gx = 0 then 'exit' else 'crashed' end,
  entry_channel, ai_tag, entry_device, has_click, entry_utm_source, entry_utm_campaign,
  case when ge = 0 then entry_path else exit_path end, ${co}sessions, conversions, crashed, engaged_pos, engaged_sum, engaged_cnt, utm_tagged,
  case when gc = 0 then vis_ids when gu + ge + gx = 3 then crash_ids end,
  case when gc = 0 then vis_cut when gu + ge + gx = 3 then crash_cut else false end
from g`;

/**
 * Day-replace, step 4 (F5): the visitors whose visit that day converted, as a bottom-k sketch
 * (grain conv_visitors), so the Heatmaps list can say how many of the visitors who clicked an
 * element converted, from the rollup.
 */
const CONV_DAYS_SQL = `with src as (${SESS_SRC})
insert into ${TT.events} (workspace_id, grain, ${TT.col}, k1, k2, k3, n, ids, ids_cut)
select $1, 'conv_visitors', d, null, null, null, count(*), ${sketchAgg(sketchHash('visitor_id')).join(', ')}
from src where converted group by d`;

/** Day-replace, step 3: the engaged-time buckets and values of the days in ($2, $3] (D4). */
const ENGAGED_DAYS_SQL = `with src as (${SESS_SRC}),
e as (select d, ${engagedBucket('engaged_ms')} b, engaged_ms from src where engaged_ms > 0)
insert into ${TT.events} (workspace_id, grain, ${TT.col}, k1, k2, k3, n)
select $1, 'engaged_bucket', d, 'engaged', b::text, null, count(*) from e group by d, b
union all select $1, 'engaged_value', d, 'engaged', b::text, engaged_ms::text, count(*) from e group by d, b, engaged_ms`;

/** The heatmap picker's counts of the points received in (lo, hi] (needs 0213's BRIN). */
const HEATMAP_SLICE_SQL = `with h as (select path, device, ${B.of('occurred_at')} d from heatmap_points
    where workspace_id = $1 and received_at > $2::timestamptz and received_at <= $3::timestamptz)
insert into ${TT.events} as t (workspace_id, grain, ${TT.col}, k1, k2, k3, n)
select $1, 'heatmap', d, path, device, null, count(*) from h group by d, path, device
union all select $1, 'heatmap_all', ${B.never}, path, device, null, count(*) from h group by path, device
on conflict (workspace_id, grain, ${TT.col}, k1, k2, k3) do update set n = t.n + excluded.n`;

/**
 * F2 (0288) + F3 + F4: the slice's clicks that carry an element spot (F1), into rollup_heat_hour by
 * page, day, device, segment, kind, element and 1/64 bin, AND the sessions behind them into
 * rollup_hour (grain heat_sessions: k1 path, k2 device, k3 kind, n clicks, a bottom-k session sketch),
 * so the room says "N clicks from M sessions" over any range without raw reads. One statement.
 *
 * Kinds: click (every click), rage, dead, plus F4's
 *   first  a visit's first click on that page (no earlier click of the session on the path);
 *   error  the click a JavaScript error followed within 3 s, counted once, when its first error arrives (CVL-574).
 * ponytail: both look at the session's earlier events in events_v2 by session; a click that arrives
 * after a later one of the same visit (rare: the tag sends in order) can make a second "first".
 * Likewise error: when a visit's earlier error arrives in a later fold tick than its later one, both count live;
 * a rebuild is exact (the probe has no received_at bound).
 *
 * The key and the position are visitor-written: anything not shaped as the tag writes it is left
 * out rather than cast. Part of ROLLUP_EVENTS_V since CVL-574 (a moved rule clears these rows with
 * RESET_HEAT_SQL / RESET_EVENTS_BATCH_SQL and rebuilds them, held to 02–04 UTC).
 */
const SPOT_OK = (a) => `jsonb_typeof(${a}.properties->'spot') = 'object'
    and ${a}.properties->'spot'->>'k' ~ '^[0-9a-z]{0,14}[.][0-9a-z]{0,14}$'
    and ${a}.properties->'spot'->>'ex' ~ '^[0-9]{1,5}$' and ${a}.properties->'spot'->>'ey' ~ '^[0-9]{1,5}$'`;
const CLICK_COLS = (a) => `${a}.event_id, ${a}.event_key, ${a}.session_id, ${a}.visitor_id, ${a}.path, ${a}.occurred_at,
    ${a}.device_type, ${eventChannelCol(a)}, ${a}.utm_campaign, ${a}.country, ${a}.properties->'spot' sp`;
// CVL-577: a likely bot's clicks stay out of the click map, as Recordings and the snapshot picker leave them out
// (sessions.likely_bot, 0380). The visit's row is read by its key, bounded to visits that started from a day before the
// slice to its end (an event's occurred_at is clamped to 5 minutes past its arrival), so a slice reads a day of sessions
// at most, a rebuild's old slices included; a click with no session row yet, or of an older visit, is kept.
// THE LATE-FLAG GAP: a slice folds a click as it arrives, and a visit's likely_bot can turn true after that
// (sessions-issues.ts ORs it in; likely-bot-backfill.ts flips old visits). Those clicks stay in rollup_heat_hour; only
// a day grain re-derived later (as CVL-516's issue_home, rollup-v389-grains.mjs) would drop them. CVL-574 made
// HEAT_SLICE_SQL part of ROLLUP_EVENTS_V, so the rebuild that follows re-folds every heat row from raw: the bots'
// clicks folded before CVL-577 go then, and only the late-flag gap remains.
const HEAT_SLICE_SQL = `with s as (
  select e.* from events_v2 e
  left join sessions b on b.workspace_id = $1 and b.session_id = e.session_id
    and b.started_at >= $2::timestamptz - interval '1 day' and b.started_at <= $3::timestamptz + interval '5 minutes'
  where e.workspace_id = $1 and e.event_key = any(array['autocapture', 'rageclick', 'dead_click', 'exception'])
    and e.received_at > $2::timestamptz and e.received_at <= $3::timestamptz and not e.is_internal and e.path is not null
    and not coalesce(b.likely_bot, false)),
clicks as (
  select ${CLICK_COLS('s')} from s
  where s.event_key <> 'exception' and (s.event_key <> 'autocapture' or s.properties->>'type' = 'click') and ${SPOT_OK('s')}),
k as (
  select c.*, case c.event_key when 'rageclick' then 'rage' when 'dead_click' then 'dead' else 'click' end kind from clicks c
  union all
  select c.*, 'first' from clicks c
  where c.event_key = 'autocapture' and c.session_id is not null and not exists (
    select 1 from events_v2 p where p.workspace_id = $1 and p.session_id = c.session_id and p.path = c.path
      and p.event_key = 'autocapture' and p.properties->>'type' = 'click' and not p.is_internal
      and (p.occurred_at < c.occurred_at or (p.occurred_at = c.occurred_at and p.event_id < c.event_id)))
  union all
  select x.*, 'error' from s
  cross join lateral (
    select ${CLICK_COLS('c')} from events_v2 c
    where c.workspace_id = $1 and c.session_id = s.session_id and c.event_key = 'autocapture' and not c.is_internal
      and c.properties->>'type' = 'click' and ${SPOT_OK('c')}
      and c.occurred_at <= s.occurred_at and c.occurred_at >= s.occurred_at - interval '3 seconds'
    order by c.occurred_at desc, c.event_id desc limit 1) x
  where s.event_key = 'exception' and s.session_id is not null
    -- CVL-574: the click counts for its FIRST error only. An earlier error between the click and this one already
    -- [removed when published: a note that named a real site or a private business detail]
    and not exists (
      select 1 from events_v2 p where p.workspace_id = $1 and p.session_id = s.session_id and p.event_key = 'exception'
        and not p.is_internal and p.path is not null and p.occurred_at >= x.occurred_at
        and (p.occurred_at < s.occurred_at or (p.occurred_at = s.occurred_at and p.event_id < s.event_id)))),
r as (
  select ${B.of('k.occurred_at')} d, k.path, k.device_type, k.channel_type, k.utm_campaign, k.country, k.kind, k.sp, k.session_id, k.visitor_id,
    coalesce(v.created_at < ${B.start(B.of('k.occurred_at'))}, false) ret
  from k left join visitors v on v.id = k.visitor_id),
heat as (
  insert into ${TT.heat} as t (workspace_id, ${TT.col}, path, device, channel, campaign, is_returning, country, kind, el, bx, by, n)
  select $1, d, path, device_type, channel_type, utm_campaign, ret, country, kind, sp->>'k',
    least((sp->>'ex')::int / 512, 63), least((sp->>'ey')::int / 512, 63), count(*)
  from r group by 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12
  on conflict (workspace_id, ${TT.col}, path, device, channel, campaign, is_returning, country, kind, el, bx, by)
    do update set n = t.n + excluded.n
  returning 1)
insert into ${TT.events} as t (workspace_id, grain, ${TT.col}, k1, k2, k3, n, ids, ids_cut)
select $1, 'heat_sessions', d, path, coalesce(device_type, 'unknown'), kind, count(*),
  ${sketchAgg(`case when session_id is not null then ${sketchHash('session_id')} end`).join(', ')}
from r group by d, path, coalesce(device_type, 'unknown'), kind
-- F5/F6: per element (every click), the sessions and the visitors behind its clicks.
union all
select $1, 'heat_el_sessions', d, path, coalesce(device_type, 'unknown'), sp->>'k', count(*),
  ${sketchAgg(`case when session_id is not null then ${sketchHash('session_id')} end`).join(', ')}
from r where kind = 'click' group by d, path, coalesce(device_type, 'unknown'), sp->>'k'
union all
select $1, 'heat_el_visitors', d, path, coalesce(device_type, 'unknown'), sp->>'k', count(*),
  ${sketchAgg(sketchHash('visitor_id')).join(', ')}
from r where kind = 'click' group by d, path, coalesce(device_type, 'unknown'), sp->>'k'
on conflict (workspace_id, grain, ${TT.col}, k1, k2, k3) do update set
  n = t.n + excluded.n,
  ids = ${sketchMerge('t.ids', 'excluded.ids', SKETCH_K)[0]},
  ids_cut = ${sketchMerge('t.ids', 'excluded.ids', SKETCH_K, 't.ids_cut', 'excluded.ids_cut')[1]}`;

/* [removed when published: a note that named a real site or a private business detail] */
const PRUNE_SQL = [
  `delete from ${TT.events} where workspace_id = $1 and grain <> 'heatmap_all' and ${TT.before}`,
  `delete from ${TT.sessions} where workspace_id = $1 and ${TT.before}`,
  `delete from ${TT.heat} where workspace_id = $1 and ${TT.before}`,
];

/** F2: a rebuild forgets the click rollup with the other event grains. */
const RESET_HEAT_SQL = `delete from ${TT.heat} where workspace_id = $1`;

/** The event grains a rebuild forgets (the engaged grains belong to the session version). */
const RESET_EVENTS_SQL = `delete from ${TT.events} where workspace_id = $1 and grain not in (${dayGrains})`;
const RESET_SESSIONS_SQL = [
  `delete from ${TT.sessions} where workspace_id = $1`,
  `delete from ${TT.events} where workspace_id = $1 and grain in (${dayGrains})`,
];
/**
 * CVL-485: RESET_EVENTS_SQL + RESET_HEAT_SQL and RESET_SESSIONS_SQL as batches, for a moved rule version: each statement
 * deletes the site's oldest 6 hours of one table and says how many rows went; the writer repeats them, each batch its
 * own transaction, until none are left. Not part of a rule version.
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 */
const resetBatch = (table, cond) => `with lo as (select min(${TT.col}) c from ${table} where workspace_id = $1${cond}),
d as (delete from ${table} where workspace_id = $1${cond} and ${TT.col} <= (select c from lo) + interval '6 hours' returning 1)
select count(*)::int n from d`;
const RESET_EVENTS_BATCH_SQL = [resetBatch(TT.events, ` and grain not in (${dayGrains})`), resetBatch(TT.heat, '')];
const RESET_SESSIONS_BATCH_SQL = [resetBatch(TT.sessions, ''), resetBatch(TT.events, ` and grain in (${dayGrains})`)];
/** FLIP 2: the day-replace grains rollup-v389-grains.mjs adds (none under plain or V388). */
const DAY_EXTRA_SQL = v389 ? DAY_GRAINS.map((g) => g.sql({ ...ctx389, TT, B })) : [];

  return { SLICE_READ_SQL, EVENT_SLICE_SQL, FRICTION_SAMPLES_SQL, SESSION_DAYS_CLEAR_SQL, SESSION_DAYS_SQL, CONV_DAYS_SQL, ENGAGED_DAYS_SQL, DAY_EXTRA_SQL, HEATMAP_SLICE_SQL, HEAT_SLICE_SQL, PRUNE_SQL, RESET_SESSIONS_SQL, RESET_HEAT_SQL, RESET_EVENTS_SQL,
    RESET_EVENTS_BATCH_SQL, RESET_SESSIONS_BATCH_SQL };
}

const DAY_TABLES = {
  events: 'rollup_day', sessions: 'rollup_session_day', heat: 'rollup_heat_day', col: 'day',
  days: 'day > $2::date and day <= $3::date',
  before: `day < $2::date - ${ROLLUP_KEEP_DAYS}`,
};
// [removed when published: a note that named a real site or a private business detail]
// offset is whole hours, so a day's hours are exactly the hours in [its start, the next day's start).
const utcWall = (ts) => `((${ts}) at time zone 'UTC')`;
const HOUR_TABLES = {
  events: 'rollup_hour', sessions: 'rollup_session_hour', heat: 'rollup_heat_hour', col: 'hour',
  days: `hour >= ${utcWall(dayStart('$2::date + 1'))} and hour < ${utcWall(dayStart('$3::date + 1'))}`,
  before: `hour < ${utcWall(dayStart(`$2::date - ${ROLLUP_KEEP_DAYS}`))}`,
};

// K4 part 2 (0324): the daily tables are gone and nothing writes DAILY. It is built only so the rule versions
// below keep their values: what an hour holds did not change, and a new version would rebuild every site from
// raw, losing the days older than raw's 12 months (R5) that the rollups still hold.
// ponytail: frozen version inputs; the next real rule change can drop DAILY from the hash (it rebuilds anyway).
const DAILY = build(DAY_BUCKET, DAY_TABLES);
/**
 * CVL-388: the epic's rollup rule changes (S6 the session rows split by country; S5 joins it) apply only once the
 * off-peak flip sets CVL_ROLLUP_V388=1 on the rollup writer (Railway `rollup`), so they cost one rebuild. Off, the statements and the sessions version are exactly the old ones, so a
 * daytime deploy rebuilds nothing. Rollback: unset it (the next run rebuilds the plain rows).
 */
export { ROLLUP_V388 };
const HOURLY_PLAIN = build(HOUR_BUCKET, HOUR_TABLES);
const HOURLY_COUNTRY = build(HOUR_BUCKET, HOUR_TABLES, true);
/** Every plain and V388 statement, for the byte pin (tests/rollup-v389-scaffold.test.ts): a flip-2 grain must never
 *  change them, or a deploy rebuilds every site at deploy time. */
export const HOURLY_PINNED = { plain: HOURLY_PLAIN, v388: HOURLY_COUNTRY };
/** FLIP 2: the V388 rule plus rollup-v389-grains.mjs (CVL_ROLLUP_V389, which implies V388). */
const HOURLY_389 = build(HOUR_BUCKET, HOUR_TABLES, true, true);
export { ROLLUP_V389 };
/** The writer's statements, for the hourly tables (rollup_hour, rollup_session_hour, rollup_heat_hour). */
export const HOURLY = ROLLUP_V389 ? HOURLY_389 : ROLLUP_V388 ? HOURLY_COUNTRY : HOURLY_PLAIN;
/** The slice's own read alone — what the EXPLAIN-shape test plans (events-partition-pruning.test.ts). */
export const { SLICE_READ_SQL } = HOURLY;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * of #1864, CVL_ERRORS_HOME_VISIT): also the days, up to $4, its error events HAPPENED on, since the Errors room's
 * day grains are keyed by the error's own day: an error with no visit row, or one on a later day than its visit's
 * start, arriving late, is re-derived into its day (the event grains it replaces counted it when it arrived). This
 * list is in no rule version; off, it is the old statement.
 */
export const DIRTY_DAYS_SQL = `with recursive ${keysCte('sk', '$2::timestamptz')}
select distinct to_char(${localDay('ss.started_at')}, 'YYYY-MM-DD') d from sessions ss
where ss.workspace_id = $1 and ss.started_at < ${dayStart('$4::date + 1')}
  and ss.session_id = any(array(select distinct e.session_id from events_v2 e
    where e.workspace_id = $1 and e.event_key = any(${keysOf('sk')})
      and e.received_at > $2::timestamptz and e.received_at <= $3::timestamptz and e.session_id is not null))${ERRORS_HOME_VISIT ? `
union
select distinct to_char(${localDay('e.occurred_at')}, 'YYYY-MM-DD') from events_v2 e
where e.workspace_id = $1 and e.event_key in ('exception', 'resource_error')
  and e.received_at > $2::timestamptz and e.received_at <= $3::timestamptz and e.occurred_at < ${dayStart('$4::date + 1')}` : ''}
order by 1`;

const ISO = (c) => `case when ${c} is null then null when ${c} = '-infinity' then '-infinity'
  else to_char(${c} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end`;

/** One site's state, timestamps as ISO text (or '-infinity'); has_state false before its first run. */
export const STATE_SQL = `select s.workspace_id is not null has_state, s.tz, s.events_v, s.sessions_v, s.status,
  ${ISO('s.build_as_of')} build_as_of, ${ISO('s.events_wm')} events_wm, ${ISO('s.heatmap_wm')} heatmap_wm,
  to_char(s.sessions_through, 'YYYY-MM-DD') sessions_through, ${ISO('w.created_at')} created_at, ${ISO('s.held_since')} held_since
from workspaces w left join rollup_state s on s.workspace_id = w.id where w.id = $1`;

export const SAVE_STATE_SQL = `insert into rollup_state as s (workspace_id, tz, events_v, sessions_v, status, build_as_of,
    build_next_day, events_wm, heatmap_wm, sessions_through, held_since, updated_at)
  values ($1, $2, $3, $4, $5, $6::timestamptz, ${localDay('$7::timestamptz')}, $7::timestamptz, $8::timestamptz, $9::date, $10::timestamptz, now())
  on conflict (workspace_id) do update set tz = excluded.tz, events_v = excluded.events_v, sessions_v = excluded.sessions_v,
    status = excluded.status, build_as_of = excluded.build_as_of,
    build_next_day = case when excluded.status = 'building' then excluded.build_next_day end,
    events_wm = excluded.events_wm, heatmap_wm = excluded.heatmap_wm,
    sessions_through = excluded.sessions_through, held_since = excluded.held_since, updated_at = now()`;

/** One writer per site at a time: a run that cannot take it leaves the site for the next run. */
export const LOCK_SQL = `select pg_try_advisory_xact_lock(hashtextextended('cvl-rollup:' || $1::text, 0)) ok`;

/* [removed when published: a note that named a real site or a private business detail] */
export const CLOCK_SQL = `select to_char(${localDay('$1::timestamptz')}, 'YYYY-MM-DD') today`;
export const FIRST_SESSION_DAY_SQL = `select to_char(min(${localDay('started_at')}), 'YYYY-MM-DD') first_session_day
  from sessions where workspace_id = $1 and not is_internal`;

/** FNV-1a, 31 bits: a rule version that changes whenever the SQL that applies the rule does. */
const fnv = (text) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0) & 0x7fffffff;
};
// K1: the hourly statements are part of the rule, so adding or changing them rebuilds every site from raw once.
// CVL-574: the heat statement too, so a change to how the click maps count rebuilds them.
const eventsV = (H) => fnv([ROLLUP_TZ, SKETCH_K, DAILY.EVENT_SLICE_SQL, DAILY.FRICTION_SAMPLES_SQL, DAILY.HEATMAP_SLICE_SQL,
  H.EVENT_SLICE_SQL, H.FRICTION_SAMPLES_SQL, H.HEATMAP_SLICE_SQL, H.HEAT_SLICE_SQL].join('\n'));
/** CVL-388 S5: the event rule without and with dead swipes as stuck clicks. */
export const ROLLUP_EVENTS_V_PLAIN = eventsV(HOURLY_PLAIN);
export const ROLLUP_EVENTS_V_388 = eventsV(HOURLY_COUNTRY);
/** FLIP 2. Equal to the V388 version until the first grain lands in rollup-v389-grains.mjs. */
export const ROLLUP_EVENTS_V_389 = eventsV(HOURLY_389);
/** The version this writer builds. */
export const ROLLUP_EVENTS_V = ROLLUP_V389 ? ROLLUP_EVENTS_V_389 : ROLLUP_V388 ? ROLLUP_EVENTS_V_388 : ROLLUP_EVENTS_V_PLAIN;
export const ROLLUP_EVENTS_V_OK = Object.freeze([ROLLUP_EVENTS_V_PLAIN, ROLLUP_EVENTS_V_388, ROLLUP_EVENTS_V_389]); // any while a flip spreads; every reader takes this list (CVL-863), sessions too
export const eventsVersionOk = (v) => ROLLUP_EVENTS_V_OK.includes(v);
// FLIP 2's day-replace grains belong to the session rule (an empty list adds nothing to the text under plain/V388).
const sessionsV = (H) => fnv([ROLLUP_TZ, SKETCH_K, DAILY.SESSION_DAYS_SQL, DAILY.ENGAGED_DAYS_SQL, DAILY.CONV_DAYS_SQL,
  H.SESSION_DAYS_SQL, H.ENGAGED_DAYS_SQL, H.CONV_DAYS_SQL, ...H.DAY_EXTRA_SQL].join('\n'));
/** CVL-388 S6: the session rule without and with the country split. Every reader accepts both: the sums are the same. */
export const ROLLUP_SESSIONS_V_PLAIN = sessionsV(HOURLY_PLAIN);
export const ROLLUP_SESSIONS_V_COUNTRY = sessionsV(HOURLY_COUNTRY);
/** FLIP 2. Equal to the country version until the first day grain lands in rollup-v389-grains.mjs. */
export const ROLLUP_SESSIONS_V_389 = sessionsV(HOURLY_389);
/** The version this writer builds. */
export const ROLLUP_SESSIONS_V = ROLLUP_V389 ? ROLLUP_SESSIONS_V_389 : ROLLUP_V388 ? ROLLUP_SESSIONS_V_COUNTRY : ROLLUP_SESSIONS_V_PLAIN;
export const ROLLUP_SESSIONS_V_OK = Object.freeze([ROLLUP_SESSIONS_V_PLAIN, ROLLUP_SESSIONS_V_COUNTRY, ROLLUP_SESSIONS_V_389]);
export const sessionsVersionOk = (v) => ROLLUP_SESSIONS_V_OK.includes(v);
