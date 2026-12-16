create schema if not exists operator;
create or replace view operator.event_props with (security_invoker = false) as
select e.id, e.workspace_id, e.session_id, e.event_key, e.occurred_at, e.received_at,
  case when jsonb_typeof(e.properties -> 'revenue') = 'number' then (e.properties ->> 'revenue')::numeric end as revenue,
  case when e.properties ->> 'currency' ~ '^[A-Z]{3}$' then e.properties ->> 'currency' end as currency,
  e.stage_id, e.is_internal, e.visitor_id
from events_v2 e;
create or replace view operator.purchase_stage with (security_invoker = false, security_barrier = true) as
select f.workspace_id, s.id as stage_id
from (select distinct on (workspace_id) id, workspace_id from funnels
      where kind = 'stage_model' order by workspace_id, created_at, ctid) f
join stages s on s.funnel_id = f.id and s.key = 'purchase';
;
