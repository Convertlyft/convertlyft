/**
 * #4 (touch-ups 2026-10-11): errors and friction are counted in DISTINCT
 * SESSIONS, not clicks — nine rage clicks from one person are one person.
 *
 * ANALYTICS_SQL (the dashboard's read, shared) counts events; the daily rollups
 * it can be served from cannot carry a distinct count at all. So the weekly job
 * reads the two distinct counts itself, over the same population: the same
 * window in the site's report days (K2), own visits out, and the same answered-dead-click
 * rule (`DEAD_CLICK_ANSWERED`), keyed as ANALYTICS_SQL keys its rows.
 */

// @ts-expect-error — plain ESM JavaScript, no types, deliberately shared.
import { DEAD_CLICK_ANSWERED } from '../../apps/web/live-sql.mjs';
import { REPORT_TZ } from '../../apps/web/report-tz-sql.mjs';

export const SESSION_COUNTS_SQL = `
-- [removed when published: a note that named a real site or a private business detail]
-- properties only for dead clicks (the answered rule reads them), exceptions keep just their message.
with ev as (select workspace_id, event_id, event_key, path, session_id, occurred_at,
    case when event_key = 'dead_click' then properties end properties, properties->>'message' message
  from events_v2 where workspace_id = $1 and not is_internal
    -- Only the three keys read below, so the (workspace, event_key) index serves it.
    and event_key in ('rageclick', 'dead_click', 'exception')
    and (occurred_at at time zone ${REPORT_TZ})::date between $2 and $3
    and received_at >= ($2::date)::timestamp at time zone ${REPORT_TZ} - interval '5 minutes'),
fev as (select * from ev f
  where f.event_key = 'rageclick'
     or (f.event_key = 'dead_click' and not ${DEAD_CLICK_ANSWERED})),
fr as (select event_key, path, count(distinct session_id) sessions from fev group by 1, 2),
ex as (select message, count(distinct session_id) sessions
  from ev where event_key = 'exception' group by 1)
select json_build_object(
  'friction', (select coalesce(json_agg(json_build_object('kind', event_key, 'path', path, 'sessions', sessions)), '[]'::json) from fr),
  'exceptions', (select coalesce(json_agg(json_build_object('message', message, 'sessions', sessions)), '[]'::json) from ex)
) blob`;
