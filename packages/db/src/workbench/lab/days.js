// CVL-1030: a site whose visitor-day tables (migration 0606) are switched on counts ITS OWN days, in its report zone,
// as the dashboard does. When every day of a question is built and none waits for a rebuild, the question is read
// from those tables (one row per person per day). Otherwise the whole answer is read from visits, with the same days.
// The two never mix inside one answer, and they must agree: check-days-pg.mjs proves it on a real database.
// A site with no state row is not switched on: it keeps whole UTC days, exactly as before (live.js).
import { DAY } from './data.js';
import { lit, ts } from './db.js';

/** Calendar days on a date written YYYY-MM-DD. No zone is involved. */
export const dayPlus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/**
 * Is the site switched on, and which days does a question of n days cover? One row, or none: not switched on.
 * zone: the site's report zone. d1: the day after the last one (today, the site's, or the day after a fixed last day).
 * edges: the 2n + 1 moments its days and the n days before them start at.
 * fresh: the tables are built in that zone and the job still runs. A switch-off leaves the rows where they are, and a
 * zone change is picked up by the job's next run, so neither shows in any other way.
 * through_ok: the job has passed the end of the newest day.
 * now: the moment to take as now, in milliseconds. Left out, it is the database's own clock, which is what the workbench
 * uses. A check gives one, so that it does not depend on the hour it runs at.
 */
// ponytail: 6 hours. The job runs every 15 minutes outside its closed windows, the longest of which is 02:00 to 04:30 UTC, so its mark is under 3 hours old while it runs. Raise it if a window grows.
export const stateSql = (ws, n, last, now = null) => {
  const clock = now == null ? 'now()' : ts(now);
  return `select z.zone, to_char(x.d1, 'YYYY-MM-DD') as d1,
    st.zone = z.zone and st.through > ${clock} - interval '6 hours' as fresh, st.through >= (x.d1::timestamp at time zone z.zone) as through_ok,
    (select json_agg((extract(epoch from (g::date::timestamp at time zone z.zone)) * 1000)::bigint order by g)
       from generate_series((x.d1 - ${2 * n})::timestamp, x.d1::timestamp, interval '1 day') g) as edges
  from wb_visitor_day_state st join workspaces w on w.id = st.workspace_id
  cross join lateral (select coalesce(w.report_timezone, 'UTC') as zone) z
  cross join lateral (select ${last ? `least((${clock} at time zone z.zone)::date, ${lit(last)}::date + 1)` : `(${clock} at time zone z.zone)::date`} as d1) x
  where st.workspace_id = ${lit(ws)}`;
};

/** The site days from lo up to hi that wait for a rebuild. A queued mark names a UTC day; the site days it overlaps wait (0606, wb_visitor_day_span). */
export const waitingSql = (ws, zone, lo, hi) => `select distinct to_char(sd, 'YYYY-MM-DD') as d from wb_visitor_day_dirty q
  cross join lateral generate_series((q.day::timestamp at time zone 'UTC' at time zone ${lit(zone)})::date::timestamp,
    (((q.day + 1)::timestamp - interval '1 microsecond') at time zone 'UTC' at time zone ${lit(zone)})::date::timestamp, interval '1 day') sd
  where q.workspace_id = ${lit(ws)} and q.day >= ${lit(lo)}::date - 1 and q.day <= ${lit(hi)}::date and sd >= ${lit(lo)}::date and sd < ${lit(hi)}::date`;

/** Which days an answer means and where it was read, as the screen and the terminal say it. waiting: null when the queue was not read. */
export function waitingDays(st, waiting) {
  const wait = waiting && new Set(waiting);
  if (wait && !st.through_ok) wait.add(dayPlus(st.d1, -1)); // the job has not passed the end of the newest day yet
  return wait;
}
/** asked: how many site days the question reads (the period before too). Some days waiting: those are read from visits, the rest from the day tables. */
export function daysOf(st, waiting, hour, asked = Infinity) {
  const wait = waitingDays(st, waiting), n = wait?.size, some = `${n === 1 ? '1 day is' : `${n} days are`} not built yet`;
  const why = hour ? 'hours are read from visits'
    : !st.fresh ? 'the day tables are not up to date, so this was read from visits'
    : !wait ? 'the workbench cannot see which days are built, so this was read from visits'
      : !n ? null : n >= asked ? `${some}, so this was read from visits` : `${some}, so those were read from visits and the rest from the day tables`;
  return { zone: st.zone, source: !why ? 'day tables' : n && n < asked && !hour ? 'day tables and visits' : 'visits', why };
}

const first = (...cols) => `jsonb_build_array(${cols.join(', ')})`;

/** CVL-1057: the browser and OS families the tag sends (convertlyft packages/db/src/sessions-issues.ts; 0617's CHECK), by name. */
export const FAMILY = {
  browser: { chrome: 'Chrome', safari: 'Safari', edge: 'Edge', firefox: 'Firefox', opera: 'Opera', ios_webview: 'iOS in-app browser', other: 'Other' },
  os: { windows: 'Windows', macos: 'macOS', ios: 'iOS', android: 'Android', linux: 'Linux', other: 'Other' },
};
/** The two as columns of a person (u), from the 9th and 10th place of their first visit (fst). A visit with neither began before recording did (1 Dec 2026): Not recorded, never Other. */
export const FAM_COLS = `,
      ${['browser', 'os'].map((k, i) => `coalesce(case r.fst->>${8 + i} ${Object.entries(FAMILY[k]).map(([v, l]) => `when ${lit(v)} then ${lit(l)}`).join(' ')} else r.fst->>${8 + i} end, 'Not recorded') as ${k}`).join(', ')}`;
// The rows an answer is counted from, in one shape for both sources: a person's day (the day tables) or one visit
// (visits = 1). What follows them (people, time series, an open number) is then the same SQL for both.
// The day tables' own rules apply to visits too, so the two agree: an error is a crash or an exception, a visit with
// no end ends where it began, a visit with no visitor is left out, and ties go by the visit's id.
const dayList = (ds) => `array[${ds.map(lit).join(', ')}]::date[]`;
const fromTables = (site, dA, dB, skip) => `select visitor_id, day, first_at as started_at, first_session_id as session_id, last_at, visits, events, converted, had_error as err,
        ${first('channel_detail', 'device', 'utm_source', 'utm_campaign', 'referring_domain', 'landing', 'country', 'city')} as fst, last_channel_detail as last_channel
      from wb_visitor_day where workspace_id = ${lit(site)} and day >= ${lit(dA)}::date and day < ${lit(dB)}::date${skip.length ? ` and day <> all(${dayList(skip)})` : ''}`;
const fromVisits = (site, win, dA, dB, real, only = null, fam = false) => `select visitor_id, (started_at at time zone ${lit(win.zone)})::date as day, started_at, session_id, coalesce(last_at, started_at) as last_at, 1 as visits, coalesce(event_count, 0) as events,
        coalesce(converted, false) as converted, coalesce(crashed or had_exception, false) as err,
        ${first('entry_channel_detail', 'entry_device', 'entry_utm_source', 'entry_utm_campaign', 'entry_referring_domain', 'entry_path', 'country', 'city', ...(fam ? ['entry_browser', 'entry_os'] : []))} as fst, entry_channel_detail as last_channel
      from sessions where workspace_id = ${lit(site)} and started_at >= (${lit(dA)}::date::timestamp at time zone ${lit(win.zone)}) and started_at < (${lit(dB)}::date::timestamp at time zone ${lit(win.zone)})
        and ${real} and visitor_id is not null${only ? ` and (started_at at time zone ${lit(win.zone)})::date = any(${dayList(only)})` : ''}`;
// A day is built or waits as a whole, and days do not overlap, so one person's rows from both sides roll up as from one.
// fam: the question uses browser or OS, which the day tables do not hold, so it is read from visits (CVL-1057).
const rows = (site, win, dA, dB, real, fam = false) => {
  if (!win.built || fam) return fromVisits(site, win, dA, dB, real, null, fam);
  const w = (win.waiting ?? []).filter((d) => d >= dA && d < dB).sort();
  return w.length ? `${fromTables(site, dA, dB, w)}\n      union all\n      ${fromVisits(site, win, w[0], dayPlus(w.at(-1), 1), real, w)}` : fromTables(site, dA, dB, []);
};

/**
 * CVL-994 A7: the event keys that mean a step, as the product names them (its tag and its Shopify pixel). A site that
 * sends other keys for these steps reads as Looked only until they are added here (or the reader is given
 * event_meanings, A7 part 2). Converted comes from the visit's own mark, not an event.
 */
export const STEP_KEYS = { 1: ['add_to_cart', 'product_added_to_cart'], 2: ['begin_checkout', 'checkout_started', 'payment_info_submitted'] };
/** The furthest event step per person (k), for the visits in s; `fromSql`/`toSql` are the days' bounds as SQL timestamps. */
export const stepCte = (tag, site, fromSql, toSql) => `k${tag} as (
    select visitor_id, max(case when event_key in (${STEP_KEYS[2].map(lit).join(', ')}) then 2 else 1 end) as k from events_v2
    where workspace_id = ${lit(site)} and received_at >= ${fromSql} - interval '1 day' and received_at < ${toSql} + interval '1 day'
      and occurred_at >= ${fromSql} and occurred_at < ${toSql} and event_key in (${[...STEP_KEYS[1], ...STEP_KEYS[2]].map(lit).join(', ')})
      and visitor_id in (select visitor_id from s${tag}) group by visitor_id),`;
export const STEP_COL = `case when r.conv then 'Converted' when k.k = 2 then 'Started checkout' when k.k = 1 then 'Added to cart' else 'Looked only' end as step`;

/** The roll-up of a switched-on site's days dA up to dB: the rows (s), one row per person (u), the people who pass the filters (f). */
export function siteRoll(tag, site, win, dA, dB, pick, real, step = false, isNew = true, fam = false) {
  const at = (d) => `(${lit(d)}::date::timestamp at time zone ${lit(win.zone)})`; // a site midnight as a moment
  return `s${tag} as (${rows(site, win, dA, dB, real, fam)}),
  ${step ? `${stepCte(tag, site, at(dA), at(dB))}
  ` : ''}u${tag} as (
    select r.visitor_id, r.visits, r.events, r.conv, r.err, r.last_seen,${step ? ` ${STEP_COL},` : ''}
      coalesce(r.fst->>0, '(none)') as first_channel, coalesce(r.fst->>1, '(none)') as device, coalesce(r.fst->>2, '(none)') as first_source,
      coalesce(r.fst->>3, '(none)') as first_campaign, coalesce(r.fst->>4, '(none)') as first_referrer, coalesce(r.fst->>5, '(none)') as first_landing,
      coalesce(r.fst->>6, '(none)') as country, coalesce(r.fst->>7, '(none)') as city, coalesce(r.last_channel, '(none)') as last_channel,
      case when r.visits >= 6 then '6 or more visits' when r.visits >= 3 then '3 to 5 visits' when r.visits = 2 then '2 visits' else '1 visit' end as visits_band,
      case when r.conv then 'Yes' else 'No' end as converted, case when r.err then 'Yes' else 'No' end as hit_error${isNew ? `,
      case when v.created_at >= (${lit(dA)}::date::timestamp at time zone ${lit(win.zone)}) then 'New in this period' else 'Seen before' end as is_new` : ''}${fam ? FAM_COLS : ''}
    from (
      select visitor_id, sum(visits)::int as visits, coalesce(sum(events), 0)::bigint as events, bool_or(converted) as conv, bool_or(err) as err, max(last_at) as last_seen,
        (array_agg(fst order by started_at, session_id))[1] as fst, (array_agg(last_channel order by started_at desc, session_id desc))[1] as last_channel
      from s${tag} group by visitor_id) r${isNew ? `
    left join visitors v on v.id = r.visitor_id` : ''}${step ? ` left join k${tag} k on k.visitor_id = r.visitor_id` : ''}),
  f${tag} as (select * from u${tag} where ${pick})`;
}

/** The time series: whole site days from dA (win.per of them to a bucket), or hours from the moment `start`. */
export const siteTime = (tag, win, dA, start, line) => `(select coalesce(json_agg(t), '[]'::json) from (
      select ${win.per ? `((s.day - ${lit(dA)}::date) / ${win.per})` : `floor(extract(epoch from (s.started_at - ${ts(start)})) / 3600)`}::int as b, ${line ? `f.${line}` : 'null::text'} as line,
        count(distinct s.visitor_id) as users, coalesce(sum(s.visits), 0) as visits, coalesce(sum(s.events), 0) as events, count(distinct s.visitor_id) filter (where s.converted) as converted
      from s${tag} s join f${tag} f using (visitor_id) group by 1, 2) t)`;

/** The rows of one bucket of an open number: whole site days of the day tables, or the visits that began inside it. */
export const siteBucket = (win, o) => (win.built
  ? `day >= (${ts(o.t[0])} at time zone ${lit(win.zone)})::date and day < (${ts(o.t[1])} at time zone ${lit(win.zone)})::date`
  : `started_at >= ${ts(o.t[0])} and started_at < ${ts(o.t[1])}`);
