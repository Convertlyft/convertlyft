import { hoursOf, sketchCountAgg } from './rollup-core-sql.mjs';
import { REPORT_TZ } from './report-tz-sql.mjs';

// CVL-473: the phone side is phones AND tablets, as the page list counts it (heatmap-sql.mjs devOf: iPhones were stored
// as 'tablet' until 2026-10-04); a click with no device is on neither side, as the list keeps it in no_device.
const devIs = (col, p) => `${col} = any(case when ${p}::text = 'mobile' then array['mobile', 'tablet'] else array[${p}::text] end)`;
// CVL-642: the channel segment in Traffic's rows: 'ai_tools' is both AI codes (Traffic's one row), any other code itself.
const chanIs = (p) => `(${p}::text is null or channel = any(case when ${p}::text = 'ai_tools' then array['llm_referral', 'ai_referral'] else array[${p}::text] end))`;

// F2 (SPEED-SCALE-BUILD) — the Heatmaps room's click read: one page over a date range, from the
// click rollup (0288; its hourly twin 0322 since K4, written by rollup-writer.mjs), never from events_v2. Per element: its
// clicks and where on it they landed, in 1/64 bins.
//
// $1 workspace · $2 path · $3 from · $4 to (the site's report days, inclusive: the hourly rollups since K4) · $5 kind ('click' | 'rage' |
// 'dead') · then each segment, null = all: $6 device · $7 channel · $8 campaign · $9 is_returning ·
// $10 country.
// ponytail: the 200 most-clicked elements; a page with more is a list nobody reads past.
export const HEAT_ELEMENTS_SQL = `with b as (
  select el, bx, by, sum(n)::int n from rollup_heat_hour
  where workspace_id = $1 and path = $2 and ${hoursOf('$3::date', '$4::date')} and kind = $5
    and ($6::text is null or ${devIs('device', '$6')}) and ${chanIs('$7')}
    and ($8::text is null or campaign = $8) and ($9::boolean is null or is_returning = $9)
    and ($10::text is null or country = $10)
  group by el, bx, by)
select el, sum(n)::int clicks, jsonb_agg(jsonb_build_array(bx, by, n) order by n desc, bx, by) bins
from b group by el order by clicks desc, el limit 200`;

/**
 * F3: everything the click map needs for one page and device, in one read:
 *   clicks, sessions  from the heat_sessions sketch grain (rollup_hour), so "N clicks from M sessions"
 * [removed when published: a note that named a real site or a private business detail]
 *   elements          per element its clicks and 1/64 bins (rollup_heat_hour), the 200 most clicked
 *   list              F5/F6: the 50 most-clicked elements (every click), each with its visitors and
 *                     sessions (sketches) and how many of those visitors converted — exact while
 *                     the sketches are whole, null (said as "cannot say yet") once they are sampled
 *   snapshots         the five newest kept /rec.js recordings that showed this page on this device,
 *                     the page the click map is drawn on (the newest first; the room offers the rest)
 * $1 workspace · $2 path · $3 device · $4 kind · $5 from · $6 to (report days, inclusive; hourly rows since K4) · F7's
 * segments, null = all: $7 channel · $8 campaign · $9 returning · $10 country.
 * The snapshot pick is the one place this touches events_v2: an existence probe per recording.
 */
export const HEAT_KINDS = ['click', 'rage', 'dead', 'error', 'first'];

/** The longest range one click-map read covers. */
export const HEAT_MAX_DAYS = 366;
/** QA-111: a site is recording click positions when it stored some in this many days; older rows alone are a stopped tag. */
export const HEAT_RECORDING_DAYS = 3;

/**
 * The route's parameters after $1, validated: [path, device, kind, from, to, channel, campaign,
 * returning, country] — the last four optional segments (F7), null = all. Throws on bad input.
 */
export function heatClickParams(url, dates) {
  const q = url.searchParams;
  const path = String(q.get('path') ?? '');
  const device = q.get('device') ?? 'desktop';
  const kind = q.get('kind') ?? 'click';
  if (!path.startsWith('/') || path.length > 300) throw new Error('bad path');
  if (!/^[\w-]{1,20}$/.test(device) || !HEAT_KINDS.includes(kind)) throw new Error('bad heat params');
  const channel = q.get('channel') || null;
  const campaign = q.get('campaign') || null;
  const visitor = q.get('visitor') || null;
  const country = q.get('country') || null;
  if (channel && !/^[\w-]{1,40}$/.test(channel)) throw new Error('bad channel');
  if (campaign && campaign.length > 100) throw new Error('bad campaign');
  if (visitor && visitor !== 'new' && visitor !== 'returning') throw new Error('bad visitor');
  if (country && !/^[A-Z]{2}$/.test(country)) throw new Error('bad country');
  // At most HEAT_MAX_DAYS in one read (security review): the rollup keeps 731 days, and a member
  // asking for every day of it would scan every sketch the workspace has.
  const [from, to] = dates;
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
  if (!(span >= 1 && span <= HEAT_MAX_DAYS)) throw new Error('bad heat range');
  return [path, device, kind, ...dates, channel, campaign, visitor == null ? null : visitor === 'returning', country];
}

/** F7: the site's last ten change markers, for "before and after a change". $1 workspace. */
export const HEAT_MARKERS_SQL = `select json_build_object('markers', coalesce(json_agg(json_build_object(
    'at', to_char(marked_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD'), 'note', left(note, 120), 'source', source) order by marked_at desc), '[]'::json)) blob
  from (select marked_at, note, source from change_markers where workspace_id = $1 order by marked_at desc, id limit 10) m`;

// CVL-898: written in two parts, so the machine door's cvl_click_map runs the same read without the recordings to draw
// on (HEAT_CLICK_COUNTS_SQL below). HEAT_CLICK_SQL is the two joined: the statement it was before the split (one SQL
// comment lost its ticket id, which now sits above the second part).
const HEAT_CLICK_COUNTS = `with seg as (select ($7::text is not null or $8::text is not null or $9::boolean is not null or $10::text is not null) on_)
select json_build_object(
  'segmented', (select on_ from seg),
  -- With a segment (F7), clicks are summed from the click rollup and no session count is claimed:
  -- the session sketch is kept per page, device and kind only.
  'clicks', case when (select on_ from seg) then (select coalesce(sum(n), 0)::int from rollup_heat_hour
      where workspace_id = $1 and path = $2 and ${devIs('device', '$3')} and kind = $4 and ${hoursOf('$5::date', '$6::date')} and ${chanIs('$7')} and ($8::text is null or campaign = $8)
         and ($9::boolean is null or is_returning = $9) and ($10::text is null or country = $10))
    else (select coalesce(sum(n), 0)::int from rollup_hour
      where workspace_id = $1 and grain = 'heat_sessions' and k1 = $2 and ${devIs('k2', '$3')} and k3 = $4 and ${hoursOf('$5::date', '$6::date')}) end,
  'sessions', case when (select on_ from seg) then null else (select ${sketchCountAgg('h', 'ids_cut')} from rollup_hour r left join lateral unnest(r.ids) h on true
    where r.workspace_id = $1 and r.grain = 'heat_sessions' and r.k1 = $2 and ${devIs('r.k2', '$3')} and r.k3 = $4
      and ${hoursOf('$5::date', '$6::date', 'r.hour')}) end,
  'sessions_estimated', (select coalesce(bool_or(ids_cut), false) from rollup_hour
    where workspace_id = $1 and grain = 'heat_sessions' and k1 = $2 and ${devIs('k2', '$3')} and k3 = $4 and ${hoursOf('$5::date', '$6::date')}),
  'elements', (select coalesce(json_agg(x order by x.clicks desc, x.el), '[]'::json) from (
    select el, sum(n)::int clicks, json_agg(json_build_array(bx, by, n) order by n desc, bx, by) bins from (
      select el, bx, by, sum(n)::int n from rollup_heat_hour
       where workspace_id = $1 and path = $2 and ${devIs('device', '$3')} and kind = $4 and ${hoursOf('$5::date', '$6::date')}
         and ${chanIs('$7')} and ($8::text is null or campaign = $8)
         and ($9::boolean is null or is_returning = $9) and ($10::text is null or country = $10)
       group by el, bx, by) b
    group by el order by clicks desc, el limit 200) x),
  'list', case when (select on_ from seg) then '[]'::json else (select coalesce(json_agg(x order by x.clicks desc, x.el), '[]'::json) from (
    select cl.el, cl.clicks, vs.visitors, se.sessions,
      case when vs.cut or cv.cut then null
        else (select count(distinct h)::int from unnest(vs.hs) h where h = any(coalesce(cv.hs, '{}'::bigint[]))) end converted
    from (select k3 el, sum(n)::int clicks from rollup_hour
           where workspace_id = $1 and grain = 'heat_el_visitors' and k1 = $2 and ${devIs('k2', '$3')} and ${hoursOf('$5::date', '$6::date')}
           group by k3 order by sum(n) desc, k3 limit 50) cl
    join (select r.k3 el, ${sketchCountAgg('h', 'ids_cut')}::int visitors, coalesce(bool_or(r.ids_cut), false) cut,
            array_agg(distinct h) filter (where h is not null) hs
          from rollup_hour r left join lateral unnest(r.ids) h on true
          where r.workspace_id = $1 and r.grain = 'heat_el_visitors' and r.k1 = $2 and ${devIs('r.k2', '$3')} and ${hoursOf('$5::date', '$6::date', 'r.hour')}
          group by r.k3) vs using (el)
    left join (select r.k3 el, ${sketchCountAgg('h', 'ids_cut')}::int sessions
          from rollup_hour r left join lateral unnest(r.ids) h on true
          where r.workspace_id = $1 and r.grain = 'heat_el_sessions' and r.k1 = $2 and ${devIs('r.k2', '$3')} and ${hoursOf('$5::date', '$6::date', 'r.hour')}
          group by r.k3) se using (el)
    cross join (select array_agg(distinct h) filter (where h is not null) hs, coalesce(bool_or(r.ids_cut), false) cut
          from rollup_hour r left join lateral unnest(r.ids) h on true
          where r.workspace_id = $1 and r.grain = 'conv_visitors' and ${hoursOf('$5::date', '$6::date', 'r.hour')}) cv
  ) x) end,
  -- Owner bug 10-19: the click rollups start at 0322's first build (2026-10-13 12:00Z on most sites, never backfilled),
  -- while the room's summary counts every event of the range. The first day this page has stored clicks, in the
  -- site's report zone, so the map says its own window and the two numbers never silently disagree.
  'since', (select to_char((min(hour) at time zone 'UTC') at time zone ${REPORT_TZ}, 'YYYY-MM-DD') from rollup_heat_hour
    where workspace_id = $1 and path = $2),
  -- QA-105 (Pane 5): whether this SITE is recording click positions. Clicks reach the click rollup only with the
  -- position the heatmap lane adds (properties.spot); a site whose tag runs no heatmap lane has clicks but no rows,
  -- and "0 clicks" there would be a measured zero that is false. QA-111: recording means positions in the last
  -- HEAT_RECORDING_DAYS days, so a site that stopped (convertlyft.example, last 10-13) is not shown as live.
  'recording', exists (select 1 from rollup_heat_hour where workspace_id = $1
    and hour >= (now() at time zone 'UTC') - interval '${HEAT_RECORDING_DAYS} days'),
  -- The last day this page stored a click position, in the site's report zone: said when the site has stopped.
  'last_day', (select to_char((max(hour) at time zone 'UTC') at time zone ${REPORT_TZ}, 'YYYY-MM-DD') from rollup_heat_hour
    where workspace_id = $1 and path = $2),
  -- QA-105 (0400): the smallest share of visitors whose click positions were kept on a day that fed this map (a big
  -- site is sampled), and whether today hit the site's daily cap. null when those days are not recorded (an older
  -- day, or a snippet that set its own rate): the map then claims nothing about a sample. The site's days are UTC
  -- days, so they are matched to the map's hours as clicks_scaled matches them, not to the range's report dates.
  -- QA-121 (0405): a day whose rate rose counts its lower rate here, so a range holding its sampled hours says so.
  'sample', (select min(least(d.rate, coalesce(d.rate_before, d.rate))) from heatmap_site_day d where d.workspace_id = $1 and exists (select 1 from rollup_heat_hour h
    where h.workspace_id = $1 and h.path = $2 and ${devIs('h.device', '$3')} and h.kind = $4 and h.hour::date = d.day and ${hoursOf('$5::date', '$6::date', 'h.hour')})),
  -- Pane 5 (#1057 nit): a day that fed the map with no site-day row (before 0400) kept every visitor, so it counts as 1:
  -- a range mixing such days with sampled ones says "on some days".
  'sample_max', (select max(coalesce(d.rate, 1)) from (select distinct h.hour::date fed from rollup_heat_hour h
      where h.workspace_id = $1 and h.path = $2 and ${devIs('h.device', '$3')} and h.kind = $4 and ${hoursOf('$5::date', '$6::date', 'h.hour')}) f
    left join heatmap_site_day d on d.workspace_id = $1 and d.day = f.fed),
  -- QA-121: how many days fed the map, so one day sampled for part of it says "in some hours", not "on some days".
  'sample_days', (select count(distinct h.hour::date)::int from rollup_heat_hour h
      where h.workspace_id = $1 and h.path = $2 and ${devIs('h.device', '$3')} and h.kind = $4 and ${hoursOf('$5::date', '$6::date', 'h.hour')}),
  -- Pane 5 (PRE-PASS #1057): scaled DAY BY DAY by that day's own rate (a day with no row is every visitor), so a range
  -- mixing sampled and whole days is not scaled as if every day were sampled.
  -- QA-121 (0405): a day whose rate rose scales the hours before the switch's hour by the rate it rose from.
  'clicks_scaled', (select round(coalesce(sum(h.n / coalesce(case when d.switched_at is not null and d.rate_before > 0
        and h.hour < date_trunc('hour', d.switched_at at time zone 'UTC') then d.rate_before else d.rate end, 1)), 0))::int
    from rollup_heat_hour h
    left join heatmap_site_day d on d.workspace_id = h.workspace_id and d.day = h.hour::date and d.rate > 0
    where h.workspace_id = $1 and h.path = $2 and ${devIs('h.device', '$3')} and h.kind = $4 and ${hoursOf('$5::date', '$6::date', 'h.hour')}
      -- CVL-642 (review of #1876): a segmented side's scaled count is its segment's, as its plain count is.
      and ${chanIs('$7')} and ($8::text is null or h.campaign = $8) and ($9::boolean is null or h.is_returning = $9)
      and ($10::text is null or h.country = $10)),
  'capped_today', coalesce((select capped from heatmap_site_day where workspace_id = $1
    and day = (now() at time zone 'UTC')::date), false)`;
// CVL-473 is the comment that opens this part. The ticket id is kept here and not in the SQL: this part does not open
// with a statement word, so the served-strings scan (no-internal-ticket-ids.test.ts) reads it as text a tool could say.
const HEAT_CLICK_SNAPSHOTS = `,
  -- A bot's recording is never a snapshot, and among the newest 50 the recordings of most uploads are tried
  -- first (4 and up alike, newest first): the page itself (its Discover event) often lands in a later upload, so a short
  -- visit often holds no page to draw on (prod 10-23: 12 of 12 sampled 4+ held it, 15 of 18 of 2-3, 3 of 16 of one).
  -- [removed when published: a note that named a real site or a private business detail]
  'snapshots', (select coalesce(json_agg(json_build_object('session', s.session_id, 'at', s.started_at) order by s.many desc, s.started_at desc),
    '[]'::json) from (select * from (
    select r.session_id, r.started_at, least(r.upload_count, 4) as many from replay_recordings r
      left join sessions ss on ss.workspace_id = $1 and ss.session_id = r.session_id
     where r.workspace_id = $1 and r.format = 'rec1' and r.started_at > now() - interval '30 days'
       and not coalesce(ss.likely_bot, false)
       and exists (select 1 from events_v2 e where e.workspace_id = $1 and e.session_id = r.session_id
        and e.event_key = 'pageview' and e.path = $2 and ${devIs('e.device_type', '$3')} and e.received_at >= r.started_at - interval '1 day')
    order by r.started_at desc limit 50) c order by c.many desc, c.started_at desc limit 5) s)`;
export const HEAT_CLICK_SQL = `${HEAT_CLICK_COUNTS}${HEAT_CLICK_SNAPSHOTS}
) blob`;
/**
 * CVL-898: HEAT_CLICK_SQL without `snapshots`, for the machine door's cvl_click_map: the same counts from the same
 * rollup rows, and no recording picked (that part is the only one that reads replay_recordings and events_v2).
 */
export const HEAT_CLICK_COUNTS_SQL = `${HEAT_CLICK_COUNTS}
) blob`;
