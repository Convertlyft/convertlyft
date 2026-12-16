set local lock_timeout = '3s';

create or replace view operator.heat_hour with (security_invoker = false) as
select h.workspace_id, h.hour, h.path, h.device, h.channel, h.campaign, h.is_returning, h.country, h.kind, h.el, h.bx, h.by, h.n
from public.rollup_heat_hour h;

create or replace view operator.heat_rollup with (security_invoker = false) as
select r.workspace_id, r.grain, r.hour, r.k1, r.k2, r.k3, r.n, r.m, r.ids, r.ids_cut
from public.rollup_hour r
where r.grain in ('heat_sessions', 'heat_el_sessions', 'heat_el_visitors', 'conv_visitors', 'friction', 'friction_country');

create or replace view operator.outbound_hour with (security_invoker = false) as
select r.workspace_id, r.hour, r.k2 as path, (case when r.k1 ~* '^https?://' then lower(substring(r.k1 from '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^/?#@]*@)?([^/?#:]+)'))
    when r.k1 ~* '^(mailto|tel|sms):' then lower(substring(r.k1 from '^([A-Za-z]+):')) end) as host, r.n
from public.rollup_hour r
where r.grain = 'outbound';

create or replace view operator.click_targets with (security_invoker = false) as
select e.id, e.workspace_id, e.session_id, e.visitor_id, e.event_key, e.path, e.device_type, e.occurred_at, e.received_at,
  case when e.properties -> 'spot' ->> 'k' ~ '^[0-9a-z]{0,14}[.][0-9a-z]{0,14}$' then e.properties -> 'spot' ->> 'k' end as el,
  case when (e.properties -> 'elements' -> 0) ->> 'tag' ~ '^[a-z][a-z0-9-]{0,19}$' then (e.properties -> 'elements' -> 0) ->> 'tag' end as el_tag,
  case when (e.properties -> 'elements' -> 0) ->> 'id' ~ '^[A-Za-z_][A-Za-z0-9_:.-]{0,79}$' then (e.properties -> 'elements' -> 0) ->> 'id' end as el_id,
  case when jsonb_typeof((e.properties -> 'elements' -> 0) -> 'classes') = 'array' then (
    select nullif(string_agg(c, ' ' order by o), '') from jsonb_array_elements_text((e.properties -> 'elements' -> 0) -> 'classes') with ordinality x(c, o)
     where o <= 4 and c ~ '^[A-Za-z_-][A-Za-z0-9_-]{0,39}$') end as el_classes,
  case when n.name !~ '[^[:space:]@]+@[^[:space:]@]+[.][[:alpha:]]{2,}' then left(n.name, 80) end as el_name,
  (case when coalesce(e.properties ->> 'href', (e.properties -> 'elements' -> 0) ->> 'href') ~* '^https?://' then lower(substring(coalesce(e.properties ->> 'href', (e.properties -> 'elements' -> 0) ->> 'href') from '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^/?#@]*@)?([^/?#:]+)'))
    when coalesce(e.properties ->> 'href', (e.properties -> 'elements' -> 0) ->> 'href') ~* '^(mailto|tel|sms):' then lower(substring(coalesce(e.properties ->> 'href', (e.properties -> 'elements' -> 0) ->> 'href') from '^([A-Za-z]+):')) end) as href_host
from public.events_v2 e
cross join lateral (select (case when jsonb_typeof((e.properties -> 'elements' -> 0)) = 'object' then coalesce((case when jsonb_typeof((e.properties -> 'elements' -> 0)) = 'object' then nullif(btrim(regexp_replace((e.properties -> 'elements' -> 0)->>'text', '\s+', ' ', 'g')), '') end), (case when jsonb_typeof((e.properties -> 'elements' -> 0)) = 'object' then coalesce(
    case when (e.properties -> 'elements' -> 0)->>'tag' in ('input', 'select', 'textarea') then coalesce(('the ' || (left(nullif(btrim(regexp_replace((e.properties -> 'elements' -> 0)->>'name', '[^[:alnum:]]+', ' ', 'g')), ''), 40)) || ' ' || (case when (e.properties -> 'elements' -> 0)->>'tag' = 'select' then 'list'
    when (e.properties -> 'elements' -> 0)->>'input_type' in ('checkbox', 'radio') then 'tick box'
    when (e.properties -> 'elements' -> 0)->>'input_type' in ('submit', 'button', 'reset', 'image') then 'button' else 'box' end)), ('a ' || (case when (e.properties -> 'elements' -> 0)->>'tag' = 'select' then 'list'
    when (e.properties -> 'elements' -> 0)->>'input_type' in ('checkbox', 'radio') then 'tick box'
    when (e.properties -> 'elements' -> 0)->>'input_type' in ('submit', 'button', 'reset', 'image') then 'button' else 'box' end) || ' with no name')) end,
    case when nullif((e.properties -> 'elements' -> 0)->>'id', '') is not null then ('the ' || (case (e.properties -> 'elements' -> 0)->>'tag' when 'a' then 'link' when 'button' then 'button'
    when 'img' then 'picture' when 'picture' then 'picture' when 'svg' then 'icon'
    when 'video' then 'video' else case when (e.properties -> 'elements' -> 0)->>'tag' ~ '^(p|h[1-6]|span)$' then 'text' else 'section' end end) || ' #' || ((e.properties -> 'elements' -> 0)->>'id')) end) end), case (e.properties -> 'elements' -> 0)->>'tag' when 'a' then 'a link' when 'button' then 'a button'
    when 'img' then 'a picture' when 'picture' then 'a picture' when 'svg' then 'an icon'
    when 'video' then 'a video' else case when (e.properties -> 'elements' -> 0)->>'tag' ~ '^(p|h[1-6]|span)$' then 'some text' else 'a section' end end) end) as name) n
where e.event_key in ('autocapture', 'rageclick', 'dead_click', 'dead_swipe', 'outbound_click');

create or replace view operator.page_scroll with (security_invoker = false) as
select e.id, e.workspace_id, e.session_id, e.event_key, e.path, e.device_type, e.occurred_at, e.received_at,
  case when e.event_key = 'pageleave' and jsonb_typeof(e.properties -> 'max_scroll') = 'number'
         and (e.properties ->> 'max_scroll')::numeric between 0 and 100 then (e.properties ->> 'max_scroll')::numeric::int
       when e.event_key = 'scroll' and e.properties ->> 'depth' in ('25', '50', '75', '90', '100') then (e.properties ->> 'depth')::int end as depth
from public.events_v2 e
where e.event_key in ('pageview', 'pageleave', 'scroll');

create or replace view operator.recordings with (security_invoker = false) as
select r.workspace_id, r.session_id, r.started_at, r.last_at, r.truncated,
  (r.format = 'rec1' and coalesce(r.upload_count, 0) > 0) as playable
from public.replay_recordings r;

create or replace view operator.heat_site_day with (security_invoker = false) as
select d.workspace_id, d.day, d.points, d.rate, d.capped, d.rate_before, d.switched_at
from public.heatmap_site_day d;

revoke all on operator.heat_hour, operator.heat_rollup, operator.outbound_hour, operator.click_targets, operator.page_scroll,
  operator.recordings, operator.heat_site_day from public;
grant select on operator.heat_hour, operator.heat_rollup, operator.outbound_hour, operator.click_targets, operator.page_scroll,
  operator.recordings, operator.heat_site_day to workbench_reader;
grant select (report_timezone) on table public.workspaces to workbench_reader;
