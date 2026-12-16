// CVL-863: two of the morning digest's reads (packages/db digest-detect-*.ts) on the hourly rollups, so the biggest
// site's digest finishes inside its statement cap. Both count what HAPPENED in the reported UTC day(s) (occurred_at),
// as the dashboard does, not what arrived then (received_at): only a late beacon moves between days (Orch, 23 Nov).
//
// Each statement reads rollup_hour for what the writer has folded (received at or before the site's events
// watermark) and raw events_v2 for the tail received after it. A site whose rollup is not ready at a version this
// code accepts (and not held, CVL-485) gets watermark -infinity: everything is read from raw events, with the same occurred-day meaning.
// The tail's received_at lower bound is the occurred_at one less five minutes: ingest clamps occurred_at to at most
// five minutes after received_at, so it drops no row and lets Postgres prune the months (events-partition-pruning).
import { SKETCH_K, sketchCountAgg, sketchHash } from './rollup-core-sql.mjs';

/** The events watermark of a site whose rollup this reader may use; -infinity otherwise. $1 site, `versions` the
 *  int[] parameter holding the accepted event versions (rollup-versions.mjs ROLLUP_EVENTS_V_OK). */
const ST = (versions) => `st as (select coalesce((select s.events_wm from rollup_state s where s.workspace_id = $1
    and s.status = 'ready' and (s.events_v = any(${versions}::int[]) or s.held_since is not null)), '-infinity'::timestamptz) w)`;

/**
 * Sessions that reached each stage of one funnel in one UTC day, the floor conversionFindings judges a step by.
 * The 'stage' grain's session sketches (k1 stage_id) unioned with the raw tail's session hashes, counted once:
 * a stage is the funnel's by its stage_id, as the grain keys it. Exact while no sketch is cut (SKETCH_K distinct), the
 * KMV estimate after; `estimated` says which (the digest then
 * words it "about N", owner 23 Nov). $1 site, $2 funnel, $3 the UTC day, $4 accepted event versions.
 */
export const DIGEST_STAGE_SESSIONS_SQL = `with ${ST('$4')},
stg as (select s.id from stages s where s.funnel_id = $2),
z as (
  select r.k1 stage_id, h, r.ids_cut c from rollup_hour r left join lateral unnest(r.ids) h on true
   where r.workspace_id = $1 and r.grain = 'stage' and r.k1 in (select id::text from stg)
     and r.hour >= $3::date and r.hour < $3::date + 1
     and (select w from st) > '-infinity'::timestamptz
  union all
  select e.stage_id::text, ${sketchHash('e.session_id')}, false from events_v2 e
   where e.workspace_id = $1 and not e.is_internal and e.stage_id in (select id from stg) and e.session_id is not null
     and e.received_at > (select w from st)
     and e.received_at >= ($3::date)::timestamp at time zone 'UTC' - interval '5 minutes'
     and e.occurred_at >= ($3::date)::timestamp at time zone 'UTC' and e.occurred_at < ($3::date + 1)::timestamp at time zone 'UTC')
select stage_id, ${sketchCountAgg('h', 'c', SKETCH_K)}::int sessions, coalesce(bool_or(c), false) estimated
  from z group by stage_id`;

/**
 * Dead pages over the trailing UTC days ending on the reported day, in two steps the planner cannot turn into a walk
 * over every site's week: (1) candidate pages and their pageviews from the 'path' grain (k1 the raw path, m pageviews)
 * plus the raw tail; (2) for those only, no event that is not passive and no staged event on that path in the window,
 * each probe a (workspace_id, path, received_at) range. $1 site, $2 the reported day, $3 trailing days, $4 the
 * pageview floor, $5 the most pages, $6 accepted event versions, $7 the passive event keys (text[]).
 */
export const DIGEST_DEAD_PAGES_SQL = `with ${ST('$6')},
win as (select ($2::date - $3::int + 1) d0, ($2::date - $3::int + 1)::timestamp at time zone 'UTC' f_at,
    ($2::date + 1)::timestamp at time zone 'UTC' end_at),
cand as (
  select r.k1 path, r.m n from rollup_hour r
   where r.workspace_id = $1 and r.grain = 'path' and r.k1 is not null
     and r.hour >= (select d0 from win) and r.hour < $2::date + 1
     and (select w from st) > '-infinity'::timestamptz
  union all
  select e.path, 1 from events_v2 e
   where e.workspace_id = $1 and not e.is_internal and e.event_key = 'pageview' and e.path is not null
     and e.received_at > (select w from st) and e.received_at >= (select f_at from win) - interval '5 minutes'
     and e.occurred_at >= (select f_at from win) and e.occurred_at < (select end_at from win)),
pv as (select path, sum(n)::int pageviews from cand group by path having sum(n) >= $4::int)
select p.path, p.pageviews from pv p
 where not exists (select 1 from events_v2 e
   where e.workspace_id = $1 and e.path = p.path and not e.is_internal
     and e.received_at >= (select f_at from win) - interval '5 minutes'
     and e.occurred_at >= (select f_at from win) and e.occurred_at < (select end_at from win)
     and (e.event_key <> all($7::text[]) or e.stage_id is not null))
 order by p.pageviews desc, p.path asc
 limit $5::int`;
