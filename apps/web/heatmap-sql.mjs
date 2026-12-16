// The Heatmaps page's two VISIT reads (redesign, app audit 2026-09-30,
// 04-understand/heatmaps). GET /heatmap (explore-sql.mjs) is the pointer cloud
// over the photo; these count VISITS, one browser session that opened a page,
// because a sample count says how much a pointer moved, not how many people
// were there (brief change[3]).
//
//   /heatmap-list      the busiest pages by visits, per device, with their photo
//                      state. The start list and the page picker. ?q= searches
//                      every page with visits, not only the 60 listed.
//   /heatmap-evidence  one page's scroll reach and taps, for both devices.
//
// GET /heatmap-pages (HEATMAP_META_SQL) is untouched: its shape is pinned by
// the rollup twin (rollup-paths-sql.mjs, PR #382).
//
// Device: phone = events_v2.device_type mobile OR tablet (iPhones were stored
// as 'tablet' until 2026-10-04 09:42 UTC, so these dates cannot tell the two
// apart); computer = desktop. Every events_v2 read keeps the received_at lower
// bound (partition pruning), with the 5 minutes of slack paths-sql.mjs uses.
// $from/$to are days in the site's report zone (K2).
//
// CVL-577: a likely_bot visit (sessions.likely_bot, 0380) is left out of both, as Recordings (replay-sql.mjs) and the
// heat map's snapshot picker (heat-sql.mjs) leave it out: one lookup per visit on the sessions key, never a probe per
// event row.
//
// Dead clicks are the Friction page's population (MCP/API backlog 51): the
// tracker's dead_click rows that nothing answered (`deadClickAnswered`,
// live-sql.mjs). Counting every row put 25 on this page where Friction and the
// agent tools put 0.
import { notLocalFile } from './summary-sql.mjs'; // CVL-763 follow-up (UX review row 4): a local file is no page
import { deadClickAnswered } from './live-sql.mjs';
import { REPORT_TZ } from './report-tz-sql.mjs';

const win = (f, t) => `occurred_at >= (${f}::date)::timestamp at time zone ${REPORT_TZ}
    and occurred_at < (${t}::date + 1)::timestamp at time zone ${REPORT_TZ}
    and received_at >= (${f}::date)::timestamp at time zone ${REPORT_TZ} - interval '5 minutes'`;
const devOf = (over = '') => `case when bool_or(device_type in ('mobile', 'tablet'))${over} then 'phone'
      when bool_or(device_type = 'desktop')${over} then 'computer' else 'no_device' end`;
const DEV = devOf();

/** How many pages the list holds; search reaches the rest. */
export const HEATMAP_LIST_LIMIT = 60;

// $1 ws, $2 from, $3 to, $4 search text ('' = none). pagesTotal counts every
// page with a visit in the range; matched, the ones the search kept. A visit
// with no device recorded counts only in `visits`.
export const HEATMAP_LIST_SQL = `
with pv as (select path, session_id, ${DEV} dev
  from events_v2
  where workspace_id = $1 and not is_internal and event_key = 'pageview' and path is not null and session_id is not null
    and ${win('$2', '$3')} and ${notLocalFile('path')}
  group by 1, 2),
person as (select pv.* from pv left join sessions s on s.workspace_id = $1 and s.session_id = pv.session_id
  where not coalesce(s.likely_bot, false)),
per as (select path, count(*) visits, count(*) filter (where dev = 'phone') phone,
    count(*) filter (where dev = 'computer') computer
  from person group by 1),
hit as (select * from per where $4::text = '' or strpos(lower(path), lower($4::text)) > 0),
top as (select * from hit order by visits desc, path limit ${HEATMAP_LIST_LIMIT}),
sh as (select path, max(status) filter (where device = 'mobile') photo_phone,
    max(status) filter (where device = 'desktop') photo_computer
  from screenshots where workspace_id = $1 and path in (select path from top) group by 1)
select json_build_object(
  'pagesTotal', (select count(*) from per),
  'matched', (select count(*) from hit),
  'pages', (select coalesce(json_agg(json_build_object('path', top.path, 'visits', top.visits,
      'phone', top.phone, 'computer', top.computer, 'photoPhone', sh.photo_phone, 'photoComputer', sh.photo_computer)
      order by top.visits desc, top.path), '[]'::json)
    from top left join sh using (path))
) blob`;

// $1 ws, $2 path, $3 from, $4 to. Per device:
//   reach {opened, noDepth, fold, reached[{depth 25|50|75|90|100, visits}]}: the
//     deepest of pageleave.max_scroll and the scroll milestones, both a share of
//     the SCROLLABLE distance (tracker.ts); a page that fits the screen counts
//     100. A visit with no reading counts as not reaching any depth.
//   taps {totals{clicks, visits, dead, deadVisits, rage, rageVisits},
//     elements[<=10]{chain, clicks, visits, dead, deadVisits, nLabels,
//     labels[<=3]{text, n}, nLinks, nSections, section, oneLink}}: autocapture
//     clicks by the first two links of the element chain, only from visits that
//     opened the page, so tapping visits are a subset of opened ones. Rage
//     clicks carry no element (tracker.ts), so they are a total only. Labels are
//     the 3 most common texts by count, never max().
export const HEATMAP_EVIDENCE_SQL = `
with ev as materialized (select workspace_id, event_id, occurred_at, session_id, event_key, device_type, properties from events_v2
  where workspace_id = $1 and not is_internal and path = $2
    and event_key in ('pageview', 'pageleave', 'scroll', 'autocapture', 'dead_click', 'rageclick')
    and ${win('$3', '$4')}
    -- QA-097: a day's slack after the range, as page-types-sql's report read, so a past range (the refusal's
    -- "Show yesterday") stops walking at its end instead of running to now.
    and received_at < ($4::date + 1)::timestamp at time zone ${REPORT_TZ} + interval '1 day'),
-- Review of #1990: left out with NOT EXISTS (an anti join at any size), never NOT IN (hashed only while the bots fit in
-- work_mem, else re-scanned per event row: the cliff on a long range of a bot-heavy page).
bot as (select s.session_id from sessions s
  where s.workspace_id = $1 and s.likely_bot and s.session_id in (select session_id from ev where session_id is not null)),
v as (select session_id, ${DEV} dev,
    bool_or(event_key = 'pageview') opened,
    greatest(max((properties->>'max_scroll')::numeric) filter (where event_key = 'pageleave'),
             max((properties->>'depth')::numeric) filter (where event_key = 'scroll')) depth,
    -- F4: the screen height the visit opened the page on (pageview viewport_h), for the average fold.
    avg((properties->>'viewport_h')::numeric) filter (where event_key = 'pageview' and properties->>'viewport_h' ~ '^[0-9]{2,5}$') vh
  from ev where session_id is not null and not exists (select 1 from bot where bot.session_id = ev.session_id) group by 1),
reach as (select dev, json_build_object(
    'opened', count(*) filter (where opened),
    'noDepth', count(*) filter (where opened and depth is null),
    'fold', round(avg(vh) filter (where opened))::int,
    'reached', json_build_array(
      json_build_object('depth', 25, 'visits', count(*) filter (where opened and depth >= 25)),
      json_build_object('depth', 50, 'visits', count(*) filter (where opened and depth >= 50)),
      json_build_object('depth', 75, 'visits', count(*) filter (where opened and depth >= 75)),
      json_build_object('depth', 90, 'visits', count(*) filter (where opened and depth >= 90)),
      json_build_object('depth', 100, 'visits', count(*) filter (where opened and depth >= 100)))) r
  from v group by dev),
-- QA-097 (Pane 5): each event carries its visit's device and whether that visit opened the page, from a window over
-- [removed when published: a note that named a real site or a private business detail]
-- [removed when published: a note that named a real site or a private business detail]
-- evv both read all of it, so the page's events are fetched once.
evv as (select ev.*, bool_or(event_key = 'pageview') over w opened, ${devOf(' over w')} dev
  from ev where session_id is not null and not exists (select 1 from bot where bot.session_id = ev.session_id) window w as (partition by session_id)),
c as (select ev.session_id, ev.event_key, ev.dev,
    case when jsonb_typeof(ev.properties->'elements') = 'array' then
      (select string_agg((e->>'tag') || coalesce('.' || (e->'classes'->>0), ''), '<' order by o)
         from jsonb_array_elements(ev.properties->'elements') with ordinality t(e, o) where o <= 2) end chain,
    -- CVL-728: the tag stores a "#" link's href as "#"; it goes nowhere, so it names no link ("Link to #").
    nullif(nullif(regexp_replace(coalesce(ev.properties->'elements'->0->>'href', ''), '^https?://[^/]+', ''), ''), '#') href,
    nullif(left(btrim(ev.properties->'elements'->0->>'text'), 120), '') txt
  from evv ev
  where ev.opened and (ev.event_key = 'rageclick' or (ev.event_key = 'dead_click' and not ${deadClickAnswered('ev', '$3')})
    or (ev.event_key = 'autocapture' and ev.properties->>'type' = 'click'))),
el as (select dev, chain,
    count(*) filter (where event_key = 'autocapture') clicks,
    count(distinct session_id) filter (where event_key = 'autocapture') visits,
    count(*) filter (where event_key = 'dead_click') dead,
    count(distinct session_id) filter (where event_key = 'dead_click') dead_visits,
    count(distinct txt) n_labels,
    count(distinct href) n_links,
    count(distinct nullif(split_part(href, '/', 2), '')) n_sections,
    min(nullif(split_part(href, '/', 2), '')) section,
    min(href) one_link
  from c where chain is not null group by 1, 2),
lab as (select dev, chain, json_agg(json_build_object('text', txt, 'n', n) order by n desc, txt) labels
  from (select dev, chain, txt, count(*) n, row_number() over (partition by dev, chain order by count(*) desc, txt) rn
        from c where chain is not null and txt is not null group by 1, 2, 3) x where rn <= 3 group by 1, 2),
tot as (select dev, json_build_object(
    'clicks', count(*) filter (where event_key = 'autocapture'),
    'visits', count(distinct session_id) filter (where event_key = 'autocapture'),
    'dead', count(*) filter (where event_key = 'dead_click'),
    'deadVisits', count(distinct session_id) filter (where event_key = 'dead_click'),
    'rage', count(*) filter (where event_key = 'rageclick'),
    'rageVisits', count(distinct session_id) filter (where event_key = 'rageclick')) t
  from c group by dev),
top as (select el.dev, json_agg(json_build_object('chain', el.chain, 'clicks', el.clicks, 'visits', el.visits,
    'dead', el.dead, 'deadVisits', el.dead_visits, 'nLabels', el.n_labels, 'labels', coalesce(lab.labels, '[]'::json),
    'nLinks', el.n_links, 'nSections', el.n_sections, 'section', el.section, 'oneLink', case when el.n_links = 1 then el.one_link end)
    order by el.visits desc, el.dead_visits desc, el.chain) elements
  from (select *, row_number() over (partition by dev order by visits desc, dead_visits desc, chain) rn from el) el
  left join lab using (dev, chain) where el.rn <= 10 group by el.dev)
select coalesce(json_object_agg(d.dev, json_build_object('reach', reach.r,
    'taps', json_build_object('totals', coalesce(tot.t, '{}'::json), 'elements', coalesce(top.elements, '[]'::json)))), '{}'::json) blob
from (select distinct dev from v) d left join reach using (dev) left join tot using (dev) left join top using (dev)`;

/** ?q= for /heatmap-list: trimmed, at most 120 characters, '' for none. */
export function heatmapSearch(q) {
  const s = String(q ?? '').trim();
  if (s.length > 120) throw new Error('bad search');
  return s;
}

/** ?path= for /heatmap-evidence: a path on the site, as /heatmap takes it. */
export function heatmapPath(p) {
  const s = String(p ?? '');
  if (!s.startsWith('/') || s.length > 300) throw new Error('bad path');
  return s;
}
