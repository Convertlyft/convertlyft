set local lock_timeout = '3s';

create schema if not exists operator;

create table if not exists operator.workbench_notes (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('analysis', 'funnel', 'note')),
  title      text not null,
  question   text,
  site_id    uuid references public.workspaces (id) on delete set null,
  from_date  date,
  to_date    date,
  body       text,
  status     text not null default 'open' check (status in ('open', 'done', 'acted')),
  next_step  text,
  steps      jsonb,
  totals     jsonb,
  created_by text not null check (created_by in ('owner', 'claude')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists workbench_notes_site_updated on operator.workbench_notes (site_id, updated_at desc);
alter table operator.workbench_notes enable row level security;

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

revoke all on schema operator from public;
revoke all on all tables in schema operator from public;
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on schema operator from %I', r);
      execute format('revoke all on all tables in schema operator from %I', r);
    end if;
  end loop;
end $$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'workbench_writer') then
    create role workbench_writer login noinherit nobypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'workbench_reader') then
    create role workbench_reader login nobypassrls;
  end if;
end $$;

alter role workbench_writer with login noinherit nobypassrls;
alter role workbench_writer set statement_timeout = '5s';
alter role workbench_writer set idle_in_transaction_session_timeout = '60s';
alter role workbench_reader with login nobypassrls;
alter role workbench_reader set default_transaction_read_only = on;
alter role workbench_reader set statement_timeout = '60s';
alter role workbench_reader set idle_in_transaction_session_timeout = '60s';

revoke all on all tables in schema public, operator from workbench_writer, workbench_reader;
revoke all on all sequences in schema public, operator from workbench_writer, workbench_reader;
revoke all on all functions in schema public, operator from workbench_writer, workbench_reader;
revoke all on schema operator from workbench_writer, workbench_reader;

grant usage on schema operator to workbench_writer;
grant select, insert, update, delete on table operator.workbench_notes to workbench_writer;
drop policy if exists workbench_writer_all on operator.workbench_notes;
create policy workbench_writer_all on operator.workbench_notes for all to workbench_writer using (true) with check (true);

grant usage on schema public, operator to workbench_reader;
grant select on table public.sessions, public.session_paths, operator.event_props to workbench_reader;
grant select (id, workspace_id, event_id, event_key, visitor_id, session_id, funnel_id, stage_id, path, occurred_at, received_at,
  utm_source, utm_medium, utm_campaign, channel_type, device_type, country, is_internal, utm_term, utm_content, referring_path,
  issue_fingerprint, first_touch_from_visitor) on table public.events_v2 to workbench_reader;
grant select (id, name, site_url) on table public.workspaces to workbench_reader;
grant select (id, workspace_id, created_at) on table public.visitors to workbench_reader;
grant select (report_timezone) on table public.workspaces to workbench_reader;
do $$
begin
  if to_regclass('operator.workbench_edits') is not null then
    grant select on table operator.workbench_edits to workbench_reader;
  end if;
end $$;
do $$
begin
  if to_regclass('operator.heat_site_day') is not null then
    grant select on operator.heat_hour, operator.heat_rollup, operator.outbound_hour, operator.click_targets, operator.page_scroll,
      operator.recordings, operator.heat_site_day to workbench_reader;
  end if;
end $$;
do $$
begin
  if to_regclass('operator.purchase_stage') is not null then
    grant select on operator.purchase_stage to workbench_reader;
  end if;
end $$;
grant execute on function public.is_workspace_member(uuid) to workbench_reader;

do $$
declare t text;
begin
  foreach t in array array['workspaces', 'session_paths', 'sessions', 'events_v2'] loop
    execute format('drop policy if exists workbench_reader_read on public.%I', t);
    execute format('create policy workbench_reader_read on public.%I for select to workbench_reader using (true)', t);
  end loop;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant usage on schema operator to cvl_eraser;
    grant select (site_id, created_by) on table operator.workbench_notes to cvl_eraser;
  end if;
end $$;
