create table if not exists shopify_compliance_requests (
  id           uuid primary key default gen_random_uuid(),
  webhook_id   text not null unique,
  shop_domain  text not null,
  topic        text not null check (topic in ('customers/data_request', 'customers/redact', 'shop/redact')),
  payload      jsonb not null,
  received_at  timestamptz not null default now(),
  completed_at timestamptz,
  result       jsonb
);
create index if not exists shopify_compliance_open_idx on shopify_compliance_requests (received_at) where completed_at is null;
create index if not exists shopify_compliance_shop_idx on shopify_compliance_requests (shop_domain);

alter table shopify_compliance_requests enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table shopify_compliance_requests from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on table shopify_compliance_requests from cvl_cron;
    grant select, update (completed_at, result, payload) on shopify_compliance_requests to cvl_cron;
    grant select (shop_domain, workspace_id) on shopify_shops to cvl_cron;
  end if;
end $$;

create or replace function shopify_app.is_our_shop(p_shop text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.shopify_shops s join public.workspaces w on w.id = s.workspace_id
                  where s.shop_domain = p_shop and w.origin = 'shopify')
$$;
revoke all on function shopify_app.is_our_shop(text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function shopify_app.is_our_shop(text) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function shopify_app.is_our_shop(text) from service_role';
  end if;
end $$;
grant execute on function shopify_app.is_our_shop(text) to cvl_shopify;

grant select, insert on shopify_compliance_requests to cvl_shopify;
drop policy if exists cvl_shopify_own on shopify_compliance_requests;
create policy cvl_shopify_own on shopify_compliance_requests to cvl_shopify
  using (shopify_app.is_our_shop(shop_domain))
  with check (shopify_app.is_our_shop(shop_domain) and completed_at is null and result is null);

grant update (ingest_disabled_at) on workspaces to cvl_shopify;

do $$
declare
  t text;
  cols text;
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    return;
  end if;
  for t in
    select x from unnest(array[
      'public.events_v2', 'public.heatmap_points', 'public.replay_chunks', 'public.replay_recordings',
      'public.replay_picks', 'public.replay_watched', 'public.sessions', 'public.visitors'
    ]) x
    union all
    select 'public.' || quote_ident(c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and not c.relispartition and c.relname ~ '^events_v2_.+$'
       and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'visitor_id' and not a.attisdropped)
  loop
    if to_regclass(t) is null then
      continue;
    end if;
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into cols
      from pg_attribute a
     where a.attrelid = t::regclass and a.attnum > 0 and not a.attisdropped
       and a.attname !~* '(secret|hash|sealed|password|^token$|^public_key$)';
    execute format('grant select (%s), delete on table %s to cvl_eraser', cols, t);
  end loop;
  if to_regclass('public.admin_hourly') is not null then
    grant select (workspace_id, visitor_ids, session_ids), update (visitor_ids, session_ids) on table public.admin_hourly to cvl_eraser;
  end if;
end $$;

drop function if exists shopify_app.user_id_by_email(text);
