// /analytics from the rollups (ROLLUPS-DESIGN.md §3), the hourly tables grouped into report-zone days (K4).
// Same parameters as ANALYTICS_SQL ($1 workspace, $2/$3 the site's report days) plus, in the 'params' form,
// $4 = events_wm and $5 = sessions_through. Every field is its rollup rows plus
// the same aggregate over `tail` (events received after W) and `so` (visits after
// sessions_through); friction adds the change the tail makes to dead clicks it
// answers (rollup-core-sql.mjs frictionDeltaCtes, with hi = infinity).
import {
  ENTRY_CHANNEL, VERY_SLOW, VITAL_METRICS, VITAL_RATING_BUCKETS, READ_DAY_BUCKET, channelOf, dayHour, dayStart, engagedBucket, epochUs,
  estimatedJson, excEnvOf, frictionDeltaCtes, hourDay, sampleDayIn, hoursOf, inpOldOf, inpSpecOf, keysCte, keysOf, overOf, percentileCtes, readDay, readDayStart, sketchCountAgg,
  sketchHash, sketchRows, slowLoadJson, slowSplitOf, stateCte, sthruHour, vitalBucket, vitalsOf,
} from './rollup-core-sql.mjs';
import { CHANNEL_THIS_VISIT } from './rollup-flag.mjs';
import { elementNameSql, elementTextSql } from './element-name-sql.mjs';
import { CLICK_SEEN } from './channel-sql.mjs';
// CVL-484: the columns ENTRY_CHANNEL reads under CVL_CHANNEL_THIS_VISIT (none when it is off: the text stays the old one).
const SO_CAME_BACK = CHANNEL_THIS_VISIT ? ' entry_inherited, entry_referring_domain,' : '';
import { REPORT_TZ } from './report-tz-sql.mjs';
import { analyticsUnstitched } from './unstitched-orders-sql.mjs';
import { notLocalFile } from './summary-sql.mjs'; // CVL-763 follow-up (UX review row 4): a local file is no page
import { shoppingSplitCtes } from './channel-sql.mjs';
import { COUNTED_FORM_SIGS, FORM_EVENT_KEYS_SQL, notAFormEvent } from './form-purpose-sql.mjs';

const count = sketchCountAgg('h', 'c');
const SESS = sketchHash('session_id');
const NOT_OWN = `(fp is null or fp not like 'own:%')`;
// The value grains are not here: a percentile reads only its target buckets' values (valueSeek).
const GRAINS = ['key', 'scroll', 'contact', 'outbound', 'vital_bucket', 'vital_page', 'vital_visit', 'inp_old', 'slow_split',
  'slow_over', 'res', 'res_path', 'exc', 'exc_env', 'own_crash', 'friction', 'friction_country', 'friction_sample', 'engaged_bucket', 'form'];
const vbucket = (e) => vitalBucket('vm.m', `(${e}.properties->>vm.m)::numeric`);
/** One target bucket's stored values: per report day, one range seek of rollup_hour_key over its hours. */
export const valueSeek = (grain, dayRange, k1, b) => `select r2.k3::numeric::float8 v, r2.n from ${dayRange} dd
    join rollup_hour r2 on r2.workspace_id = $1 and r2.grain = '${grain}' and r2.hour >= ${dayHour('dd.d')}
      and r2.hour < ${dayHour('dd.d + 1')} and r2.k1 = ${k1} and r2.k2 = (${b})::text`;
/**
 * QA-043: the window's values of one target bucket, as ONE range seek over the window's hours. Per day (valueSeek over
 * `days`) the planner estimated generate_series at 1,000 days, ran it as the inner loop and kept the hour bound out of
 * the index condition: every hour of that bucket ever stored, cut to the window after (Pane 5: 2,048 rows read, 8,192
 * [removed when published: a note that named a real site or a private business detail]
 */
export const windowValueSeek = (grain, k1, b) => `select r2.k3::numeric::float8 v, r2.n from rollup_hour r2
    where r2.workspace_id = $1 and r2.grain = '${grain}' and r2.hour >= ${dayHour('$2::date')}
      and r2.hour < ${dayHour('$3::date + 1')} and r2.k1 = ${k1} and r2.k2 = (${b})::text`;
/** The same bucket's values among the tail's web_vitals. */
export const tailVitals = (metric, b, dayCond = 'true') => `select (tl.properties->>(${metric}))::numeric::float8, 1 from tail tl
    where tl.event_key = 'web_vitals' and ${dayCond} and tl.properties->>(${metric}) is not null
      and (${metric} <> 'inp' or ${inpSpecOf('tl')})
      and ${vitalBucket(metric, `(tl.properties->>(${metric}))::numeric`)} = ${b}`;
/**
 * CVL-442 S9: CTE `tvx` — the tail's web_vitals readings, one row per (load, metric) with tailVitals' own value and
 * [removed when published: a note that named a real site or a private business detail]
 * days: 35 day × metric targets). The rows are tailVitals' rows; tvxValues is its filter over them.
 */
const TVX = `tvx as materialized (select tl.d, vm.m metric, (tl.properties->>vm.m)::numeric v,
    ${vitalBucket('vm.m', '(tl.properties->>vm.m)::numeric')} b
  from tail tl cross join unnest(array[${VITAL_METRICS.map((m) => `'${m}'`).join(', ')}]) vm(m)
  where tl.event_key = 'web_vitals' and tl.properties->>vm.m is not null and (vm.m <> 'inp' or ${inpSpecOf('tl')}))`;
const tvxValues = (metric, b, dayCond = 'true') => `select x.v::float8, 1 from tvx x where x.metric = ${metric} and x.b = ${b} and ${dayCond}`;
const dayOf = (t) => `split_part(${t}.g, '|', 1)::date`;
const metricOf = (t) => `split_part(${t}.g, '|', 2)`;
const argmax = (col) => `(select v from (select ${col} v, sum(n) c from egj e2
    where e2.message is not distinct from exc.message and ${col} is not null group by 1) z order by c desc, v limit 1)`;
const rating = (m) => {
  const [g, p] = VITAL_RATING_BUCKETS[m];
  return `'${m}', json_build_object('good', coalesce(sum(n) filter (where metric = '${m}' and b <= ${g}), 0),
      'mid', coalesce(sum(n) filter (where metric = '${m}' and b > ${g} and b <= ${p}), 0),
      'poor', coalesce(sum(n) filter (where metric = '${m}' and b > ${p}), 0))`;
};
const sameFriction = (x) => `${x}.kind = friction.event_key and ${x}.path is not distinct from friction.path`;
const vit = (m) => `'${m}', (select p from pa_res where g = '${m}')`;
const nVit = (m) => `'n${m[0].toUpperCase()}${m.slice(1)}', (select coalesce(sum(n), 0) from vb where metric = '${m}')`;

export const analyticsRollupSql = (form) => `with recursive ${stateCte(form, { w: '$4', sthru: '$5' })},
days as (select generate_series($2::date, $3::date, interval '1 day')::date d),
b as (select ${readDayStart('$2::date')} f_at, ${readDayStart('$3::date + 1')} end_at),
${keysCte('tk', '(select w from st)')},
tail as materialized (select event_id, event_key, session_id, path, occurred_at, device_type, country, channel_type,
    issue_fingerprint fp, properties, ${readDay('occurred_at')} d
  from events_v2 where workspace_id = $1 and not is_internal and event_key = any(${keysOf('tk')})
    and received_at > (select w from st)
    and occurred_at >= (select f_at from b) and occurred_at < (select end_at from b)),
r as not materialized (select grain, ${hourDay('hour')} as day, k1, k2, k3, n, m, ids, ids_cut, latest from rollup_hour
  where workspace_id = $1 and ${hoursOf('$2::date', '$3::date')} and grain in (${GRAINS.map((g) => `'${g}'`).join(', ')})),
-- [removed when published: a note that named a real site or a private business detail]
-- and every sessions column, materialized for nothing).
rs as materialized (select grain, entry_channel, ai_tag, sessions, conversions, has_click, utm_source, utm_campaign, engaged_pos,
    crashed, ids, ids_cut from rollup_session_hour where workspace_id = $1 and grain in ('channel', 'utm', 'crashed')
    and hour >= ${dayHour('$2::date')} and hour < least(${dayHour('$3::date + 1')}, ${sthruHour('(select sthru from st)')})),
so as materialized (select session_id, entry_channel, entry_utm_source, entry_utm_campaign, entry_click_id, converted, engaged_ms,${SO_CAME_BACK}
    crashed from sessions where workspace_id = $1 and not is_internal and is_visit and not likely_bot
    and started_at >= greatest((select f_at from b), ${dayStart('(select sthru from st) + 1')})
    and started_at < (select end_at from b)),
${frictionDeltaCtes('fx', '(select w from st)', `'infinity'::timestamptz`, READ_DAY_BUCKET)},
fxw as (select * from fx where d between $2::date and $3::date and delta <> 0),
ch as (select channel, sum(sessions) sessions, sum(conversions) conversions, sum(with_click) with_click_id from (
    select ${channelOf('rs.entry_channel', 'rs.ai_tag')} channel, rs.sessions, rs.conversions,
      case when rs.has_click then rs.sessions else 0 end with_click from rs where rs.grain = 'channel'
    union all select ${ENTRY_CHANNEL}, 1, converted::int, (${CLICK_SEEN})::int from so) z group by 1),
${shoppingSplitCtes('(select f_at from b)', '(select end_at from b)')},
ut as (select src, campaign, sum(sessions) sessions, sum(conversions) conversions from (
    select utm_source src, utm_campaign campaign, sessions, conversions from rs where grain = 'utm' and utm_source is not null
    union all select entry_utm_source, entry_utm_campaign, 1, converted::int from so where entry_utm_source is not null) z
  group by 1, 2),
utm as (select * from ut order by sessions desc, src, campaign limit 10),
sx as (select coalesce(sum(sessions), 0) sessions, coalesce(sum(engaged_pos), 0) engaged, coalesce(sum(crashed), 0) crashed from (
    select sessions, engaged_pos, crashed from rs where grain = 'channel'
    union all select 1, (engaged_ms > 0)::int, crashed::int from so) z),
scr as (select depth, sum(n) n from (select k1::int depth, n from r where grain = 'scroll'
    union all select (properties->>'depth')::int, 1 from tail where event_key = 'scroll') z group by 1),
eb as (select 'all'::text g, k2::numeric b, n from r where grain = 'engaged_bucket'
  union all select 'all', ${engagedBucket('engaged_ms')}, 1 from so where engaged_ms > 0),
${percentileCtes('pe', { buckets: 'select g, b, n from eb', p: 0.5,
    valuesFor: (t) => `${windowValueSeek('engaged_value', `'engaged'`, `${t}.b`)}
      union all select engaged_ms::float8, 1 from so where engaged_ms > 0 and ${engagedBucket('engaged_ms')} = ${t}.b` })},
ct as (select method, path, sum(n) n from (select k1 method, k2 path, n from r where grain = 'contact'
    union all select coalesce(properties->>'method', 'other'), path, 1 from tail where event_key = 'contact_click') z group by 1, 2),
contact as (select * from ct order by n desc, method, path limit 10),
cmeth as (select method, sum(n) n from ct group by 1),
fr as (select k1 kind, k2 path, k3 device, n from r where grain = 'friction'
  union all select event_key, path, coalesce(device_type, 'unknown'), delta from fxw),
-- QA-043 (Pane 5): read once and summed per (kind, path, country). Inlined, each of the top friction rows re-walked
-- [removed when published: a note that named a real site or a private business detail]
frc as materialized (select kind, path, country, sum(n) n from (select k1 kind, k2 path, k3 country, n from r
    where grain = 'friction_country'
  union all select event_key, path, coalesce(country, 'unknown'), delta from fxw) z group by 1, 2, 3),
fdaily as (select kind, d, sum(n) n from (select k1 kind, day d, n from r where grain = 'friction'
    union all select event_key, d, delta from fxw) z group by 1, 2 having sum(n) > 0),
friction as (select kind event_key, path, sum(n) n from fr group by 1, 2 having sum(n) > 0
  order by sum(n) desc, 1, 2 limit 50),
gone as (select event_id from fxw where delta < 0),
-- QA-043 (Pane 5): the window's sample rows of the top friction rows, read once. fs and ftx are each inlined per top
-- [removed when published: a note that named a real site or a private business detail]
fsr as materialized (select r.k1, r.k2, r.latest from r where r.grain = 'friction_sample'
    and exists (select 1 from friction f where f.event_key = r.k1 and f.path is not distinct from r.k2)),
fs as not materialized (select r.k1 kind, r.k2 path, (x->>'t')::bigint t, (x->>'id')::uuid id, x->>'s' sid, x->>'el' el
    from fsr r cross join lateral jsonb_array_elements(r.latest->'samples') x
    where (x->>'id')::uuid not in (select event_id from gone)
  union all select event_key, path, ${epochUs('occurred_at')}, event_id, session_id, el from fxw
    where delta > 0 and session_id is not null),
ftx as (select r.k1 kind, r.k2 path, (x->>'t')::bigint t, (x->>'id')::uuid id, x->>'tx' tx
    from fsr r cross join lateral jsonb_array_elements(r.latest->'texts') x
    where (x->>'id')::uuid not in (select event_id from gone)
  union all select event_key, path, ${epochUs('occurred_at')}, event_id, el from fxw where delta > 0 and el is not null),
ob as (select href, path, sum(n) n from (select k1 href, k2 path, n from r where grain = 'outbound'
    union all select properties->>'href', path, 1 from tail where event_key = 'outbound_click') z group by 1, 2),
outb as (select o.href, sum(o.n) n, (select o2.path from ob o2 where o2.href is not distinct from o.href and o2.path is not null
    order by o2.n desc, o2.path limit 1) path from ob o group by o.href order by sum(o.n) desc, o.href limit 25),
-- summed per (day, metric, bucket) once: every reader below sums n over these keys or coarser ones, and vb
-- [removed when published: a note that named a real site or a private business detail]
vb as (select d, metric, b, sum(n) n from (select day d, k1 metric, k2::numeric b, n from r where grain = 'vital_bucket'
  union all select t.d, vm.m, ${vbucket('t')}, 1 from tail t cross join lateral ${vitalsOf('t')} vm where t.event_key = 'web_vitals') z
  group by 1, 2, 3),
${TVX},
${percentileCtes('pa', { buckets: 'select metric g, b, n from vb', p: 0.75,
    valuesFor: (t) => `${windowValueSeek('vital_value', `${t}.g`, `${t}.b`)} union all ${tvxValues(`${t}.g`, `${t}.b`)}` })},
${percentileCtes('pd', { buckets: `select d::text || '|' || metric g, b, n from vb`, p: 0.75,
    valuesFor: (t) => `${valueSeek('vital_value', `(select ${dayOf(t)} d)`, metricOf(t), `${t}.b`)}
      union all ${tvxValues(metricOf(t), `${t}.b`, `x.d = ${dayOf(t)}`)}` })},
vp as (select path, sum(n) n, sum(m) poor from (select k1 path, n, m from r where grain = 'vital_page'
    union all select path, 1, case when ${VERY_SLOW} then 1 else 0 end from tail where event_key = 'web_vitals' and path is not null) z
  group by 1),
sp as (select path, n, poor from vp where poor > 0 and ${notLocalFile('path')} order by poor desc, path limit 6),
slow as (select * from tail t where t.event_key = 'web_vitals' and t.path in (select path from sp) and ${VERY_SLOW}),
sdim as (select path, dim, k, sum(c) c from (select k1 path, k2 dim, k3 k, n c from r where grain = 'slow_split' and k1 = any(array(select path from sp))
    union all select t.path, x.dim, x.val, 1 from slow t cross join lateral ${slowSplitOf('t')} x(dim, val)) z group by 1, 2, 3),
sov as (select path, name, sum(c) c from (select k1 path, k2 name, n c from r where grain = 'slow_over' and k1 = any(array(select path from sp))
    union all select t.path, o.name, 1 from slow t cross join lateral ${overOf('t')} o(name, over) where o.over) z group by 1, 2),
srecent as (select path, x, row_number() over (partition by path order by (x->>'t')::bigint desc, x->>'s', (x->>'id')::uuid) rn
  from (select r.k1 path, ${sampleDayIn('x0')} x from r cross join lateral jsonb_array_elements(r.latest) x0
      where r.grain = 'vital_page' and r.k1 = any(array(select path from sp)) and r.latest is not null
    union all select t.path, ${slowLoadJson('t', REPORT_TZ)} from slow t) z),
spv as (select z.path, ${count} visits, coalesce(bool_or(c), false) cut from (
    select r.k1 path, h, r.ids_cut c from ${sketchRows('r')} where r.grain = 'vital_page' and r.k1 = any(array(select path from sp))
    union all select path, case when session_id is not null then ${SESS} end, false from slow) z group by z.path),
vs as (select coalesce(sum(n), 0) n, coalesce(sum(m), 0) poor from (select n, m from r where grain = 'vital_visit'
    union all select 1, case when ${VERY_SLOW} then 1 else 0 end from tail where event_key = 'web_vitals') z),
vsv as (select ${count} visits, coalesce(bool_or(c), false) cut from (
    select h, r.ids_cut c from ${sketchRows('r')} where r.grain = 'vital_visit'
    union all select case when session_id is not null then ${SESS} end, false from tail where event_key = 'web_vitals') z),
iold as (select d, sum(n) n from (select day d, n from r where grain = 'inp_old'
    union all select t.d, 1 from tail t where t.event_key = 'web_vitals' and ${inpOldOf('t')}) z group by 1 having sum(n) > 0),
-- CVL-403 (form-purpose-sql.mjs): a form key counts only the 'form' grain's rows of forms that count as forms.
kd as (select k, d, sum(n) n from (select k1 k, day d, n from r where grain = 'key' and k1 not in ${FORM_EVENT_KEYS_SQL}
    union all select k1, day, n from r where grain = 'form' and k2 in ${COUNTED_FORM_SIGS}
    union all select event_key, d, 1 from tail t where not ${notAFormEvent('t')}) z
  group by 1, 2 having sum(n) > 0),
rg as (select gk, url, isfp, sum(n) n from (select k1 gk, k2 url, k3 isfp, n from r where grain = 'res'
    union all select coalesce(fp, properties->>'url'), properties->>'url', (fp is not null)::text, 1 from tail
      where event_key = 'resource_error' and ${NOT_OWN}) z group by 1, 2, 3),
rgm as (select distinct on (gk) gk, url from (select gk, url, sum(n) c from rg where url is not null group by 1, 2) u
  order by gk, c desc, url),
res as (select g.gk, g.n, m.url, g.has_fp from (select gk, sum(n) n, bool_or(isfp = 'true') has_fp from rg group by gk) g
    left join rgm m on coalesce(m.gk, E'\\u0001') = coalesce(g.gk, E'\\u0001')
  -- CVL-513(b): our own tag's failures are not the site's; left out before the ten are chosen.
  where not (g.has_fp and exists (select 1 from issue_groups og where og.workspace_id = $1 and og.fingerprint = g.gk and og.owner = 'ours'))
  order by g.n desc, m.url, g.gk limit 10),
rpe as (select z.gk, ${count} people, coalesce(bool_or(c), false) cut from (
    select r.k1 gk, h, r.ids_cut c from ${sketchRows('r')} where r.grain = 'res'
      -- the outer exists, applied before the unnest (only the ten groups' sketches are unnested).
      and (r.k1 = any(array(select gk from res)) or (r.k1 is null and exists (select 1 from res where res.gk is null)))
    union all select coalesce(fp, properties->>'url'), case when session_id is not null then ${SESS} end, false from tail
      where event_key = 'resource_error' and ${NOT_OWN}) z
  where exists (select 1 from res where res.gk is not distinct from z.gk) group by z.gk),
rp as (select url, path, sum(n) n from (select k1 url, k2 path, n from r where grain = 'res_path'
    union all select properties->>'url', nullif(properties->>'path', ''), 1 from tail where event_key = 'resource_error'
      and properties->>'url' is not null and nullif(properties->>'path', '') is not null) z group by 1, 2),
eg as (select message, fp, sum(n) n from (select k1 message, k2 fp, n from r where grain = 'exc'
    union all select properties->>'message', fp, 1 from tail where event_key = 'exception' and ${NOT_OWN}) z group by 1, 2),
egj as (select eg.*, g.owner, g.status, case when g.owner_source = 'jev' then 'estimate' else g.owner_source end owner_source, g.fingerprint gfp from eg
  left join issue_groups g on g.workspace_id = $1 and g.fingerprint = eg.fp),
-- CVL-513(b): our own tag's failures are not the site's top exceptions.
exc as (select message, sum(n) n from egj where owner is distinct from 'ours' group by 1 order by sum(n) desc, 1 limit 10),
-- Only the ten listed messages' browsers and systems are shown, so only their rows are read: the message is an
-- [removed when published: a note that named a real site or a private business detail]
ee as (select message, dim, val, sum(n) n from (select k1 message, k2 dim, k3 val, n from r where grain = 'exc_env'
      and (k1 = any(array(select message from exc)) or (k1 is null and exists (select 1 from exc where exc.message is null)))
    union all select t.properties->>'message', x.dim, x.val, 1 from tail t cross join lateral ${excEnvOf('t')} x(dim, val)
      where t.event_key = 'exception') z
  where exists (select 1 from exc where exc.message is not distinct from z.message) group by 1, 2, 3),
own_fp as (select fingerprint from issue_groups where workspace_id = $1 and owner = 'yours' and status is distinct from 'ignored'),
own_h as (select h, r.ids_cut c from ${sketchRows('r')} where r.grain = 'own_crash' and r.k1 = any(array(select fingerprint from own_fp))
  union all select ${SESS}, false from tail where event_key = 'exception' and session_id is not null
    and fp in (select fingerprint from own_fp)),
crash_h as (select h, rs.ids_cut c from ${sketchRows('rs')} where rs.grain = 'crashed'
  union all select ${SESS}, false from so where crashed)
select json_build_object(
  'channels', (select coalesce(json_agg(json_build_object('channel', channel, 'sessions', sessions,
      'conversions', conversions, 'withClickId', with_click_id) order by sessions desc, channel), '[]'::json) from ch_split),
  'utm', (select coalesce(json_agg(json_build_object('source', src, 'campaign', campaign,
      'sessions', sessions, 'conversions', conversions) order by sessions desc, src, campaign), '[]'::json) from utm),
  'utmSessions', (select coalesce(sum(sessions), 0) from ut),
  'scroll', (select coalesce(json_agg(json_build_object('depth', depth, 'n', n) order by depth), '[]'::json) from scr),
  'engagedMedianMs', (select p from pe_res),
  'engagedSessions', (select engaged from sx),
  'sessions', (select sessions from sx),
  -- CVL-921 S5: no visit, so no rollup holds them: the raw read's own statement (unstitched-orders-sql.mjs).
  'unstitched', ${analyticsUnstitched('(select f_at from b)', '(select end_at from b)')},
  'contact', (select coalesce(json_agg(json_build_object('method', method, 'path', path, 'n', n) order by n desc, method, path), '[]'::json) from contact),
  'contactMethods', (select coalesce(json_agg(json_build_object('method', method, 'n', n) order by n desc, method), '[]'::json) from cmeth),
  'friction', (select coalesce(json_agg(json_build_object('kind', event_key, 'path', path, 'n', n,
      'sampleText', sc.tx, 'sampleQuote', sc.quote, 'sampleTag', sc.tag, 'sampleInteractive', sc.ia,
      -- CVL-562: each sample's element named as live-sql.mjs names it, read from its event by primary key (the stored
      -- samples keep its text only), with quote when the name is its own words; an event gone from events_v2 keeps
      -- the stored text (quoted, as it is text).
      'samples', (select coalesce(json_agg(json_build_object('sessionId', sid, 'element', coalesce(ne.name, el), 'quote', coalesce(ne.quote, true))
          order by t desc, id), '[]'::json)
        from (select * from fs where ${sameFriction('fs')}
          and exists (select 1 from replay_recordings rr where rr.workspace_id = $1 and rr.session_id = fs.sid)
          order by t desc, id limit 3) z
        left join lateral (select left(${elementNameSql("e.properties->'elements'->0")}, 90) name, ${elementTextSql("e.properties->'elements'->0")} is not null quote
          from events_v2 e where e.workspace_id = $1 and e.event_id = z.id and e.received_at >= to_timestamp(z.t / 1000000.0) - interval '5 minutes') ne on true),
      'devices', (select jsonb_object_agg(device, c) from (select device, sum(n) c from fr where ${sameFriction('fr')}
          group by 1 having sum(n) > 0) z),
      'countries', (select jsonb_object_agg(country, c) from (select country, sum(n) c from frc where ${sameFriction('frc')}
          group by 1 having sum(n) > 0) z))
      order by n desc, event_key, path), '[]'::json) from friction
    -- CVL-399 #9: the click sampleText quotes, read once per row, with its tag and interactive stamp from its event by
    -- primary key (the stored samples keep no tag, and adding one would change the rollup rule version and rebuild
    -- every site). An event is received at most 5 minutes before it occurred (ingest's clamp): that bounds the partitions.
    -- CVL-562 part 2: no stored text on the row, then its newest stored sample (the newest click with a visit), named
    -- from its event as live-sql.mjs names it; quote only for the element's own words. Read-time only: no rule change.
    left join lateral (select coalesce(z.tx, left(${elementNameSql("e.properties->'elements'->0")}, 90)) tx,
          case when z.tx is not null then true when e.event_id is not null then ${elementTextSql("e.properties->'elements'->0")} is not null end quote,
          e.properties->'elements'->0->>'tag' tag, e.properties->>'target_interactive' = 'true' ia
        from (select id, t, tx from ((select id, t, tx, 0 pick from ftx where ${sameFriction('ftx')} order by t desc, id limit 1)
            union all (select id, t, null, 1 from fs where ${sameFriction('fs')} order by t desc, id limit 1)) u
          order by pick limit 1) z
        left join events_v2 e on e.workspace_id = $1 and e.event_id = z.id and e.received_at >= to_timestamp(z.t / 1000000.0) - interval '5 minutes') sc on true),
  'frictionDaily', (select coalesce(json_agg(json_build_object('key', k.kind, 'daily',
      (select json_agg(coalesce(fd.n, 0) order by days.d)
        from days left join fdaily fd on fd.d = days.d and fd.kind = k.kind))
      order by k.kind), '[]'::json) from (select distinct kind from fdaily) k),
  'outbound', (select coalesce(json_agg(json_build_object('href', href, 'n', n, 'path', path) order by n desc, href), '[]'::json) from outb),
  'vitals', json_build_object(${VITAL_METRICS.map(vit).join(', ')}, ${VITAL_METRICS.map(nVit).join(', ')},
    'nInpOld', (select coalesce(sum(n), 0) from iold), 'inpOldUntil', (select to_char(max(d), 'YYYY-MM-DD') from iold)),
  'vitalsSite', json_build_object('n', (select n from vs), 'poor', (select poor from vs), 'visits', (select visits from vsv),
    'pages', (select count(*) from vp where poor > 0)),
  'vitalsRatings', (select json_build_object(${['lcp', 'inp', 'cls', 'fcp', 'ttfb'].map(rating).join(',\n    ')}) from vb),
  'vitalsDaily', (select coalesce(json_agg(json_build_object('d', days.d,
      ${['lcp', 'inp', 'cls', 'fcp', 'ttfb'].map((m) => `'${m}', (select p from pd_res where g = days.d::text || '|${m}')`).join(', ')},
      'n', (select json_build_object(${['lcp', 'inp', 'cls', 'fcp', 'ttfb']
        .map((m) => `'${m}', coalesce(sum(n) filter (where metric = '${m}'), 0)`).join(', ')}) from vb where vb.d = days.d))
      order by days.d), '[]'::json) from days),
  'slowPages', (select coalesce(json_agg(json_build_object('path', sp.path, 'n', sp.n, 'poor', sp.poor,
      'visits', (select visits from spv where spv.path = sp.path),
      'devices', (select jsonb_object_agg(k, c) from sdim where sdim.path = sp.path and dim = 'devices'),
      'countries', (select jsonb_object_agg(k, c) from sdim where sdim.path = sp.path and dim = 'countries'),
      'channels', (select jsonb_object_agg(k, c) from sdim where sdim.path = sp.path and dim = 'channels'),
      'overLine', (select jsonb_strip_nulls(jsonb_build_object(${['LCP', 'INP', 'CLS', 'FCP', 'TTFB']
        .map((v) => `'${v}', nullif(coalesce(sum(c) filter (where name = '${v}'), 0), 0)`).join(', ')}))
        from sov where sov.path = sp.path),
      'recent', (select coalesce(json_agg(json_build_object(
          'd', x->>'d', 'sessionId', x->>'s', 'device', x->>'dv', 'country', x->>'co', 'channel', x->>'ch',
          'city', x->>'city', 'slowestResourceMs', (x->>'sr')::numeric, 'longTaskMs', (x->>'lt')::numeric,
          'resourceBytes', (x->>'rb')::numeric, 'resourceCount', (x->>'rc')::numeric,
          'lcp', (x->>'lcp')::numeric, 'fcp', (x->>'fcp')::numeric, 'ttfb', (x->>'ttfb')::numeric,
          'inp', (x->>'inp')::numeric, 'cls', (x->>'cls')::numeric) order by rn), '[]'::json)
        from srecent where srecent.path = sp.path and rn <= 5))
      order by sp.poor desc, sp.path), '[]'::json) from sp),
  'contactDaily', (select coalesce(json_agg(coalesce(kd.n, 0) order by days.d), '[]'::json)
    from days left join kd on kd.d = days.d and kd.k = 'contact_click'),
  'eventDaily', (select coalesce(json_agg(json_build_object('key', ek.k, 'daily',
      (select json_agg(coalesce(kd.n, 0) order by days.d) from days left join kd on kd.d = days.d and kd.k = ek.k))
      order by ek.k), '[]'::json) from (select distinct k from kd) ek),
  'resourceErrors', (select coalesce(json_agg(json_build_object('url', res.url, 'n', res.n,
      'people', p.people, 'owner', case when res.has_fp then g.owner end, 'status', case when res.has_fp then g.status end,
      'topPath', tp.path, 'topPathN', tp.n) order by res.n desc, res.url, res.gk), '[]'::json)
    from res left join rpe p on p.gk is not distinct from res.gk
      left join issue_groups g on g.workspace_id = $1 and g.fingerprint = res.gk
      left join lateral (select path, n from rp where rp.url = res.url order by n desc, path limit 1) tp on true),
  'exceptions', (select coalesce(json_agg(json_build_object('message', message, 'n', n, 'owner', ${argmax('owner')},
      'status', ${argmax('status')}, 'ownerSource', ${argmax('owner_source')}, 'fingerprint', ${argmax('gfp')},
      'browsers', (select jsonb_object_agg(val, n) from ee where ee.message is not distinct from exc.message and dim = 'b'),
      'oses', (select jsonb_object_agg(val, n) from ee where ee.message is not distinct from exc.message and dim = 'o'))
      order by n desc, message), '[]'::json) from exc),
  'crashedSessions', (select crashed from sx),
  'crashedOwnSessions', (select count(distinct h) from own_h where h in (select h from crash_h)),
  'at', to_char(now() at time zone ${REPORT_TZ}, 'HH24:MI:SS'),
  'estimated', ${estimatedJson([
    ['resourceErrors.people', '(select bool_or(cut) from rpe)'], ['vitalsSite.visits', '(select cut from vsv)'],
    ['slowPages.visits', '(select bool_or(cut) from spv)'],
    ['crashedOwnSessions', '((select bool_or(c) from own_h) or (select bool_or(c) from crash_h))']])}
) blob`;

/** /analytics from the rollups, PR 2's form: $4 = events_wm, $5 = sessions_through. */
export const ANALYTICS_ROLLUP_SQL = analyticsRollupSql('params');
