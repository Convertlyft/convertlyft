import { REPORT_TZ } from './report-tz-sql.mjs';
// GET /funnel-keys — the event names the Funnels page needs, and the window cap
// shared with /funnel (fix batch m3–4, app audit 2026-09-30, funnels).
//
// WHY THIS EXISTS. The page read the whole /analytics payload — every event of
// the window materialised, then rescanned once per key — to fill one dropdown,
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
//
// A SKIP SCAN, NOT A PASS OVER EVENTS. Postgres 17 has no native skip scan, so
// each list is a recursive CTE that asks idx_events_v2_ws_key_time
// (workspace_id, event_key, received_at desc) for "the next key after this
// one": one index descent per key per partition, index-only. It costs the
// number of distinct keys, not the number of events. Plain EXPLAIN on prod,
// [removed when published: a note that named a real site or a private business detail]
// Only Scans throughout, the three months before the range removed from
// [removed when published: a note that named a real site or a private business detail]
//
//   keys  every key that arrived since the range began — the step menu. Bound
//         by received_at >= the range start less five minutes, the PR #331
//         rule: ingest clamps occurred_at to at most five minutes after
//         received_at, so nothing that occurred in the range is dropped. There
//         is no upper bound (nothing clamps the other way), so a past range
//         also lists keys sent after it; for a menu that is harmless.
//   ever  every key this site has EVER sent us. A saved step naming a key that
//         is not here can never count anyone, and the page says so. It reads
//         every partition, one descent per key each, which is still a few
//         hundred index probes.
//
// is_internal is not in the index, so the owner's own visits count as "sent".
// That errs toward NOT calling a step broken, which is the safe side.
export const FUNNEL_KEYS_SQL = `
with recursive
since(key) as (
  (select event_key from events_v2
    where workspace_id = $1
      and received_at >= ($2::date)::timestamp at time zone ${REPORT_TZ} - interval '5 minutes'
    order by event_key limit 1)
  union all
  select (select e.event_key from events_v2 e
      where e.workspace_id = $1 and e.event_key > since.key
        and e.received_at >= ($2::date)::timestamp at time zone ${REPORT_TZ} - interval '5 minutes'
      order by e.event_key limit 1)
    from since where since.key is not null),
ever(key) as (
  (select event_key from events_v2 where workspace_id = $1 order by event_key limit 1)
  union all
  select (select e.event_key from events_v2 e
      where e.workspace_id = $1 and e.event_key > ever.key
      order by e.event_key limit 1)
    from ever where ever.key is not null)
select json_build_object(
  'keys', (select coalesce(json_agg(key order by key), '[]'::json) from since where key is not null),
  'ever', (select coalesce(json_agg(key order by key), '[]'::json) from ever where key is not null)
) blob`;

// The longest window /funnel and /funnel-keys will count. A 60-day count was
// [removed when published: a note that named a real site or a private business detail]
// entry); "Since" and custom ranges had no ceiling at all. The page keeps the
// last 90 days of a longer range and says so (src/dashboard/internals/funnelLimits.js
// MAX_FUNNEL_DAYS, held equal by apps/web/tests/funnel-keys.test.ts).
export const FUNNEL_MAX_DAYS = 90;

// CVL-388 S16 — THE LIVE BUDGET. A funnel is counted live from events_v2, which costs about its page
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
// ~38k a day: 30 days is past it, one day is not. Past the budget the count is refused BEFORE events_v2 is
// read (apps/web/tests/funnel-big-site-s16.test.ts), sized from the daily rollup.
// [removed when published: a note that named a real site or a private business detail]
export const FUNNEL_LIVE_MAX_PAGEVIEWS = 50_000;

/** $1 ws, $2..$3 the window, $4 one more day: page views in the window, and on that day. */
export const FUNNEL_SIZE_SQL = `
select coalesce(sum(events) filter (where day between $2::date and $3::date), 0)::bigint win,
       coalesce(sum(events) filter (where day = $4::date), 0)::bigint on_day
  from rollup_daily_events
 where workspace_id = $1 and event_key = 'pageview' and (day between $2::date and $3::date or day = $4::date)`;

/** [from, to] when the window is 1..FUNNEL_MAX_DAYS days; throws otherwise (the route's 400). */
export function funnelSpan(from, to) {
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
  if (!(days >= 1 && days <= FUNNEL_MAX_DAYS)) throw new Error('funnel window');
  return [from, to];
}
