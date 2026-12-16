// CVL-889 S1: THE OVERVIEW TABLE — GET /overview?ws&from&to. One row per (site day, device, source, landing page kind)
// for the window asked for and the window of the same length before it. The browser (and the MCP read) add it up any way a
// person asks — totals, a line, bars, a split, a slicer — without another read.
//
// WHY RAW, DAY BY DAY (S1 CHECK, CVL-889 comment 12 Nov 09:32Z): no stored row carries device, source and landing page
// together (rollup_session_hour stores pairs), nor left at once or friction per visit. So each site day is one bounded read
// of `sessions` (idx_sessions_ws_started) plus that day's friction events, and a day that cannot be read in time is NAMED
// in `unread`, never counted as zero.
//
// THE SAME COUNTING AS HOME (/summary, summary-sql.mjs), by importing its code:
//   window       trafficWindow: Home's clamp (end at today, at most SUMMARY_MAX_DAYS, start at the day the site was added);
//                the window before is SUMMARY_SQL's `ws`: the same length, never before the day the site was added.
//   days         the site's report zone (readDayStart: REPORT_TZ), as Home's days are.
//   people       not internal and VISIT (likely bots out), as Home's `so` (the sessions after its sessions_through).
//                Home reads the days up to sessions_through from rollup_session_hour, which the writer derives from these
//                same rows by the same rule; this read takes every day from the rows themselves.
//   results      sessions.converted, as Home's conversions.
//   device       deviceClass(entry_device): phone, desktop, unrecorded (Home's DEVICE_CODES).
//   source       TRAFFIC_SOURCE: the source as Traffic › Sources names it.
//   kind         the landing page's type from the page types store (confirmed or estimated), else the type its address
//                alone says (addressOf, as the page-types report), else not_sorted; no landing page = unknown.
//   friction     a visit with a rage click or a dead click nothing answered (DEAD_CLICK_ANSWERED's rule, as /friction).
//   left at once LEFT_AT_ONCE below.
import { deviceClass, TRAFFIC_SOURCE } from './channel-sql.mjs';
import { deadClickAnswered } from './live-sql.mjs';
import { addressOf, shopCte } from './page-types-sql.mjs';
import { ROLLUP_V388 } from './rollup-flag.mjs';
import { readDayStart } from './rollup-core-sql.mjs';
import { VISIT, trafficWindow } from './summary-sql.mjs';

export const OVERVIEW_COLUMNS = ['day', 'device', 'source', 'kind', 'visits', 'left_at_once', 'results', 'friction', 'engaged_ms', 'engaged_n'];

// [removed when published: a note that named a real site or a private business detail]
export const LEFT_AT_ONCE = 'coalesce(s.event_count, 0) <= 2 and coalesce(s.engaged_ms, 0) < 5000';

// The friction kinds as /friction counts them (friction-sql.mjs f0): a dead swipe is a stuck click under CVL-388 S5.
const FRICTION_KEYS = `'dead_click', 'rageclick'${ROLLUP_V388 ? ", 'dead_swipe'" : ''}`;

/** One site day: $1 workspace, $2 the day (YYYY-MM-DD in the site's report zone). */
export const OVERVIEW_DAY_SQL = `with d as (select ${readDayStart('$2::date')} a, ${readDayStart('$2::date + 1')} b),
s as materialized (select session_id, entry_path, ${deviceClass('entry_device')} device, ${TRAFFIC_SOURCE} source,
    converted, event_count, engaged_ms
  from sessions where workspace_id = $1 and not is_internal and ${VISIT}
    and started_at >= (select a from d) and started_at < (select b from d)),
-- A visit's friction may come after midnight: its events up to a day past the day's end (received_at: partition bound).
fr as (select distinct f.session_id from events_v2 f
  where f.workspace_id = $1 and not f.is_internal and f.event_key in (${FRICTION_KEYS})
    and f.occurred_at >= (select a from d) and f.occurred_at < (select b from d) + interval '1 day'
    and f.received_at >= (select a from d) - interval '5 minutes'
    and f.session_id in (select session_id from s)
    and not (f.event_key = 'dead_click' and ${deadClickAnswered('f', '$2')})),
g as (select s.device, s.source, s.entry_path, count(*)::int visits, count(*) filter (where ${LEFT_AT_ONCE})::int left_at_once,
    count(*) filter (where s.converted)::int results, count(fr.session_id)::int friction,
    coalesce(sum(s.engaged_ms), 0)::float8 engaged_ms, count(s.engaged_ms)::int engaged_n
  from s left join fr on fr.session_id = s.session_id group by 1, 2, 3),
${shopCte},
-- The type is looked up once per landing page, not per visit.
k as (select p.entry_path, coalesce(${addressOf('t', 'p.key')},
    case when t.status in ('confirmed', 'estimated') then t.type end, 'not_sorted') kind
  from (select distinct entry_path, public.cvl_page_path_key(entry_path) key from g where coalesce(entry_path, '') <> '') p
  left join page_types t on t.workspace_id = $1 and t.path_key = p.key)
select $2::text "day", g.device, g.source, coalesce(k.kind, 'unknown') kind, sum(visits)::int visits,
  sum(left_at_once)::int left_at_once, sum(results)::int results, sum(friction)::int friction,
  sum(engaged_ms)::float8 engaged_ms, sum(engaged_n)::int engaged_n
from g left join k on k.entry_path = g.entry_path group by 1, 2, 3, 4`;

const DAY_MS = 86_400_000;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const daysOf = ({ from, to }) => Array.from({ length: (Date.parse(to) - Date.parse(from)) / DAY_MS + 1 }, (_, i) => addDays(from, i));

/** The window asked for (Home's rules; a bad range throws, the route's 400) and the one before it, or null when there is none. */
export function overviewWindows(rawFrom, rawTo, tz, created, now = Date.now()) {
  const [from, to] = trafficWindow([rawFrom, rawTo], tz, created, now);
  const len = daysOf({ from, to }).length;
  const start = addDays(from, -len);
  const bFrom = created && start < created ? created : start;
  const bTo = addDays(from, -1);
  return { now: { from, to }, before: bFrom <= bTo ? { from: bFrom, to: bTo } : null };
}

const tooSlow = (err) => err?.code === '57014' || /statement timeout/.test(err?.message ?? '');

/**
 * Both windows, day by day, `concurrency` days at a time. `run(sql, params)` answers rows. A day refused for time, or not
 * started before `deadline` (ms since epoch), is named in `unread` with its window; any other failure is thrown.
 */
export async function readOverview(run, ws, windows, { concurrency = 3, deadline = Infinity } = {}) {
  const jobs = [...daysOf(windows.now).map((day) => ['now', day]), ...(windows.before ? daysOf(windows.before).map((day) => ['before', day]) : [])];
  const out = { now: [], before: [], unread: [] };
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const [window, day] = jobs[next++];
      if (Date.now() > deadline) { out.unread.push({ window, day, reason: 'deadline' }); continue; }
      try {
        for (const r of await run(OVERVIEW_DAY_SQL, [ws, day])) out[window].push(OVERVIEW_COLUMNS.map((c) => r[c]));
      } catch (err) {
        if (!tooSlow(err)) throw err;
        out.unread.push({ window, day, reason: 'too_slow' });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
  const order = (a, b) => (a.join('\u0000') < b.join('\u0000') ? -1 : 1);
  out.now.sort(order);
  out.before.sort(order);
  out.unread.sort((a, b) => (a.window + a.day < b.window + b.day ? -1 : 1));
  return { window: windows.now, previous: windows.before, columns: OVERVIEW_COLUMNS, ...out };
}

/** How long /overview starts new day reads; the days after it are named in `unread` (reason deadline). */
// [removed when published: a note that named a real site or a private business detail]
export const OVERVIEW_DEADLINE_MS = 20_000;
