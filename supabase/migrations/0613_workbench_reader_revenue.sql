set local lock_timeout = '3s';

create or replace view operator.event_props with (security_invoker = false) as
select e.id, e.workspace_id, e.session_id, e.event_key, e.occurred_at, e.received_at,
  case when jsonb_typeof(e.properties -> 'revenue') = 'number' then (e.properties ->> 'revenue')::numeric end as revenue,
  case when e.properties ->> 'currency' ~ '^[A-Z]{3}$' then e.properties ->> 'currency' end as currency,
  case when e.properties ->> 'browser' in ('edge', 'chrome', 'firefox', 'opera', 'ios_webview', 'safari', 'other') then e.properties ->> 'browser' end as browser,
  case when e.properties ->> 'browser_version' ~ '^[0-9]{1,4}$' then e.properties ->> 'browser_version' end as browser_version,
  case when e.properties ->> 'os' in ('windows', 'android', 'ios', 'macos', 'linux', 'other') then e.properties ->> 'os' end as os,
  case when e.properties ->> 'os_version' ~ '^[0-9]{1,4}(\.[0-9]{1,4}){0,3}$' then e.properties ->> 'os_version' end as os_version,
  case when jsonb_typeof(e.properties -> 'screen_w') = 'number' and (e.properties ->> 'screen_w')::numeric between 0 and 100000 then (e.properties ->> 'screen_w')::numeric::int end as screen_w,
  case when jsonb_typeof(e.properties -> 'screen_h') = 'number' and (e.properties ->> 'screen_h')::numeric between 0 and 100000 then (e.properties ->> 'screen_h')::numeric::int end as screen_h,
  case when jsonb_typeof(e.properties -> 'viewport_w') = 'number' and (e.properties ->> 'viewport_w')::numeric between 0 and 100000 then (e.properties ->> 'viewport_w')::numeric::int end as viewport_w,
  case when jsonb_typeof(e.properties -> 'viewport_h') = 'number' and (e.properties ->> 'viewport_h')::numeric between 0 and 100000 then (e.properties ->> 'viewport_h')::numeric::int end as viewport_h,
  case when e.properties ->> 'language' ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,3}$' then e.properties ->> 'language' end as language,
  case when e.properties ->> 'region' ~ '^[A-Za-z0-9]{1,3}$' then e.properties ->> 'region' end as region,
  case when e.properties ->> 'shopify_event' in ('checkout_started', 'checkout_contact_info_submitted', 'checkout_address_info_submitted',
    'checkout_shipping_info_submitted', 'payment_info_submitted', 'checkout_completed') then e.properties ->> 'shopify_event' end as shopify_event,
  case when jsonb_typeof(e.properties -> 'line_item_count') = 'number' and (e.properties ->> 'line_item_count')::numeric between 0 and 100000 then (e.properties ->> 'line_item_count')::numeric::int end as line_item_count,
  e.stage_id, e.is_internal, e.visitor_id
from public.events_v2 e;

create or replace view operator.purchase_stage with (security_invoker = false, security_barrier = true) as
select f.workspace_id, s.id as stage_id
from (select distinct on (workspace_id) id, workspace_id from public.funnels
      where kind = 'stage_model' order by workspace_id, created_at, ctid) f
join public.stages s on s.funnel_id = f.id and s.key = 'purchase';

revoke all on operator.purchase_stage from public;
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on operator.purchase_stage from %I', r);
    end if;
  end loop;
end $$;
grant select on operator.purchase_stage to workbench_reader;
