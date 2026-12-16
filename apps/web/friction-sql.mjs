// GET /friction?ws&from&to[&event=dead_click|rageclick][&limit=50] — the Friction
// page's one read (app audit 2026-09-30, 03-fix/friction, brief add[0]).
//
// The page used to read the whole /analytics payload for one list of (kind, page)
// rows the server capped at 50, then /paths for a rate it only had for the 25
// busiest pages. Neither said how many VISITS were hit, which is the first thing
// an owner needs, and the list counted clicks, so one person's burst of five
// ranked above a page six people got stuck on. This read answers the page:
//
//   - totals: clicks and bursts, the distinct visits each hit, the pages, and how
//     many dead clicks were left out because something answered them;
//   - sessions: the visits in the window, the share's denominator (the same count
//     as /analytics `sessions`);
//   - list: ONE ROW PER PAGE, most visits hit first, then clicks, then path; each
//     with its page views, its dead-click part (what was clicked most, and whether
//     it was a link or button), its burst part, its visits by device and country,
//     and its three most recent RECORDED visits per kind (fix batch m3–4, Replays
//     #8: Watch is offered only for a visit that was recorded);
//   - daily: the frictionDaily series (PR #358), cut from the same clicks;
//   - outbound: the Outbound clicks card, carried here until Analytics shows it
//     (brief remove[7]: "do not delete the component until Analytics shows
//     outbound clicks").
//
// THE POPULATION IS /analytics `fev`, unchanged: rage clicks, and dead clicks that
// nothing answered (DEAD_CLICK_ANSWERED, live-sql.mjs). `event` narrows the LIST
// to one kind; the totals and the series never move with it.
//
// $1 ws · $2/$3 from/to (days in the site's report zone, K2) · $4 event (null = both) · $5 rows.
// Every events_v2 read keeps the received_at lower bound (partition pruning,
// tests/events-partition-pruning.test.ts).
import { DEAD_CLICK_ANSWERED } from './live-sql.mjs';
import { REPORT_TZ } from './report-tz-sql.mjs';
import { ROLLUP_V388 } from './rollup-flag.mjs';
import { TAIL_BOUND, stateCte } from './page-types-sql.mjs';
import { hoursOf } from './rollup-core-sql.mjs';
import { elementNameSql } from './element-name-sql.mjs';

export const FRICTION_KINDS = ['dead_click', 'rageclick'];
/** Rows per read; "Show 50 more" asks for the next multiple. */
export const FRICTION_PAGE_ROWS = 50;
export const FRICTION_MAX_ROWS = 1000;

/** [event, limit] from the query string; throws on anything else (the route's 400). */
export function frictionParams(event, limit) {
  const kind = event == null || event === '' ? null : event;
  if (kind !== null && !FRICTION_KINDS.includes(kind)) throw new Error('bad event');
  let rows = FRICTION_PAGE_ROWS;
  if (limit != null && limit !== '') {
    if (!/^\d{1,4}$/.test(limit)) throw new Error('bad limit');
    const n = Math.ceil(Number(limit) / FRICTION_PAGE_ROWS) * FRICTION_PAGE_ROWS;
    rows = Math.min(FRICTION_MAX_ROWS, Math.max(FRICTION_PAGE_ROWS, n));
  }
  return [kind, rows];
}

const IN_WINDOW = (a) => `${a}.workspace_id = $1 and not ${a}.is_internal
    and (${a}.occurred_at at time zone ${REPORT_TZ})::date between $2 and $3
    and ${a}.received_at >= ($2::date)::timestamp at time zone ${REPORT_TZ} - interval '5 minutes'`;

// The 3 most recent distinct recorded visits of one (kind, page): one per
// session, ordered by that visit's latest click (not the first 3 events, which
// repeat a visit that clicked twice — critic round 1).
const SAMPLES = `(select coalesce(json_agg(v.session_id order by v.rk), '[]'::json) from svr v
          where v.event_key = k.event_key and v.path is not distinct from k.path and v.rk <= 3)`;

export const FRICTION_SQL = `
with ${stateCte},
f0 as (select ${ROLLUP_V388 ? "case when f.event_key = 'dead_swipe' then 'dead_click' else f.event_key end event_key" : 'f.event_key'}, f.path, f.session_id, f.occurred_at, f.properties, f.device_type, f.country,
    case when f.event_key = 'dead_click' then ${DEAD_CLICK_ANSWERED} else false end answered
  from events_v2 f
  -- CVL-388 S5 (flag on): a dead swipe counts as a stuck click (dead_click), never its own kind.
  where ${IN_WINDOW('f')} and f.event_key in ('dead_click', 'rageclick'${ROLLUP_V388 ? ", 'dead_swipe'" : ''})),
fev as (select * from f0 where not answered),
lev as (select * from fev where $4::text is null or event_key = $4::text),
pg as (select path, count(distinct session_id) visits, count(*) clicks from lev group by path),
top as (select * from pg order by visits desc, clicks desc, path limit $5::int),
el as (select l.event_key, l.path, l.session_id, l.occurred_at, l.device_type, l.country,
    nullif(concat_ws('.', l.properties->'elements'->0->>'tag', l.properties->'elements'->0->'classes'->>0), '') sig,
    left(l.properties->'elements'->0->>'text', 60) txt, left(${elementNameSql("l.properties->'elements'->0")}, 60) nm,
    l.properties->>'target_interactive' ti,
    exists (select 1 from replay_recordings r where r.workspace_id = $1 and r.session_id = l.session_id) rec
  from lev l where exists (select 1 from top t where t.path is not distinct from l.path)),
kd as (select event_key, path, count(*) n, count(distinct session_id) visits,
    count(*) filter (where ti = 'true') on_controls,
    count(*) filter (where ti = 'false') off_controls,
    count(*) filter (where ti is null) unknown_controls,
    count(distinct session_id) filter (where rec) recorded
  from el group by 1, 2),
sigs as (select event_key, path, sig, txt, case when count(distinct nm) = 1 then min(nm) end nm, count(*) n, -- one name only
    row_number() over (partition by event_key, path order by count(*) desc, sig, txt) rk
  from el where event_key = 'dead_click' group by 1, 2, 3, 4),
sv as (select event_key, path, session_id, max(occurred_at) last_at from el
  where rec and session_id is not null group by 1, 2, 3),
svr as (select *, row_number() over (partition by event_key, path order by last_at desc, session_id) rk from sv),
dv as (select path, coalesce(device_type, 'unknown') k, count(distinct session_id) n from el group by 1, 2),
cv as (select path, coalesce(country, 'unknown') k, count(distinct session_id) n from el group by 1, 2),
-- CVL-388 QA-084: a top page's views from the 'path' rollup (m = its page views) up to the watermark, and the page
-- [removed when published: a note that named a real site or a private business detail]
-- [removed when published: a note that named a real site or a private business detail]
pv as (select path, sum(n)::bigint n from (
    select k1 path, m n from rollup_hour
     where workspace_id = $1 and grain = 'path' and m > 0 and (select w from st) is not null
       and ${hoursOf('$2::date', '$3::date')} and k1 in (select path from top)
    union all
    select p.path, 1 from events_v2 p
     where ${IN_WINDOW('p')} and p.event_key = 'pageview' and p.received_at > ${TAIL_BOUND} and p.path in (select path from top)) z
  group by 1),
days as (select generate_series($2::date, $3::date, interval '1 day')::date d),
fdaily as (select event_key, (occurred_at at time zone ${REPORT_TZ})::date d, count(*) n from fev group by 1, 2),
outb as (select o.properties->>'href' href, count(*) n, mode() within group (order by o.path) path
  from events_v2 o where ${IN_WINDOW('o')} and o.event_key = 'outbound_click'
  group by 1 order by count(*) desc limit 25)
select json_build_object(
  'at', to_char(now() at time zone ${REPORT_TZ}, 'HH24:MI'),
  'sessions', (select count(*) from sessions s where s.workspace_id = $1 and not s.is_internal and s.is_visit and not s.likely_bot
      and (s.started_at at time zone ${REPORT_TZ})::date between $2 and $3),
  'totals', (select json_build_object(
      'dead', count(*) filter (where event_key = 'dead_click'),
      'rage', count(*) filter (where event_key = 'rageclick'),
      'visitsAny', count(distinct session_id),
      'visitsDead', count(distinct session_id) filter (where event_key = 'dead_click'),
      'visitsRage', count(distinct session_id) filter (where event_key = 'rageclick'),
      'pages', count(distinct path),
      'answeredDead', (select count(*) from f0 where answered)) from fev),
  'list', json_build_object(
    'event', $4::text,
    'total', (select count(*) from pg),
    'pages', (select coalesce(json_agg(json_build_object(
        'path', t.path, 'visits', t.visits, 'clicks', t.clicks,
        'pageviews', coalesce((select pv.n from pv where pv.path = t.path), 0),
        'dead', (select json_build_object('n', k.n, 'visits', k.visits, 'recorded', k.recorded,
            'onControls', k.on_controls, 'offControls', k.off_controls, 'unknownControls', k.unknown_controls,
            'topElement', (select json_build_object('sig', s.sig, 'text', s.txt, 'name', s.nm, 'n', s.n) from sigs s
                where s.event_key = k.event_key and s.path is not distinct from k.path and s.rk = 1),
            'distinctElements', (select count(*) from sigs s
                where s.event_key = k.event_key and s.path is not distinct from k.path),
            'samples', ${SAMPLES})
          from kd k where k.event_key = 'dead_click' and k.path is not distinct from t.path),
        'rage', (select json_build_object('n', k.n, 'visits', k.visits, 'recorded', k.recorded, 'samples', ${SAMPLES})
          from kd k where k.event_key = 'rageclick' and k.path is not distinct from t.path),
        'devices', (select json_object_agg(d.k, d.n) from dv d where d.path is not distinct from t.path),
        'countries', (select json_object_agg(c.k, c.n) from cv c where c.path is not distinct from t.path))
      order by t.visits desc, t.clicks desc, t.path), '[]'::json) from top t)),
  'daily', (select coalesce(json_agg(json_build_object('key', k.event_key, 'daily',
      (select json_agg(coalesce(fd.n, 0) order by days.d)
        from days left join fdaily fd on fd.d = days.d and fd.event_key = k.event_key))
      order by k.event_key), '[]'::json) from (select distinct event_key from fdaily) k),
  'outbound', (select coalesce(json_agg(json_build_object('href', href, 'n', n, 'path', path) order by n desc), '[]'::json) from outb)
) blob
`;
