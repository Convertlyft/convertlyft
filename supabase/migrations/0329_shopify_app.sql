alter table billing_accounts add column if not exists billing_source text
  check (billing_source is null or billing_source in ('shopify'));

create table if not exists shopify_shops (
  shop_domain    text primary key check (shop_domain ~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$'),
  shop_gid       text not null,
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  owner_user_id  uuid not null,
  installed_at   timestamptz not null default now(),
  uninstalled_at timestamptz,
  redacted_at    timestamptz
);
create index if not exists shopify_shops_workspace_idx on shopify_shops (workspace_id);

create table if not exists shopify_sessions (
  id         text primary key,
  shop       text not null,
  sealed     text not null,
  updated_at timestamptz not null default now()
);
create index if not exists shopify_sessions_shop_idx on shopify_sessions (shop);

alter table shopify_shops enable row level security;
alter table shopify_sessions enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table shopify_shops, shopify_sessions from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on table shopify_shops, shopify_sessions from cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on shopify_shops from cvl_eraser;
    grant select (workspace_id, owner_user_id), delete on shopify_shops to cvl_eraser;
  end if;
end $$;

alter table workspaces add column if not exists origin text check (origin is null or origin in ('shopify'));

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_shopify') then
    create role cvl_shopify login;
  end if;
end $$;
alter role cvl_shopify with login nobypassrls nocreatedb nocreaterole;
alter role cvl_shopify set statement_timeout = '8s';
alter role cvl_shopify set idle_in_transaction_session_timeout = '60s';
grant usage on schema public to cvl_shopify;

create schema if not exists shopify_app;
revoke all on schema shopify_app from public;

create or replace function shopify_app.user_id_by_email(p_email text)
returns uuid language sql stable security definer set search_path = '' as $$
  select u.id from auth.users u where lower(u.email) = lower(p_email) limit 1
$$;
create or replace function shopify_app.is_shopify_origin(p_workspace uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.workspaces w where w.id = p_workspace and w.origin = 'shopify')
$$;
create or replace function shopify_app.funnel_is_shopify(p_funnel uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.funnels f join public.workspaces w on w.id = f.workspace_id
                  where f.id = p_funnel and w.origin = 'shopify')
$$;
create or replace function shopify_app.is_shop_workspace(p_workspace uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.shopify_shops s join public.workspaces w on w.id = s.workspace_id
                  where s.workspace_id = p_workspace and w.origin = 'shopify')
$$;
create or replace function shopify_app.is_shop_account(p_account uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.shopify_shops s join public.workspaces w on w.id = s.workspace_id
                  where w.billing_account_id = p_account and w.origin = 'shopify')
$$;
revoke all on all functions in schema shopify_app from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all functions in schema shopify_app from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on all functions in schema shopify_app from service_role';
  end if;
end $$;
grant usage on schema shopify_app to cvl_shopify;
grant execute on all functions in schema shopify_app to cvl_shopify;

grant select, insert, update, delete on shopify_shops, shopify_sessions to cvl_shopify;
drop policy if exists cvl_shopify_all on shopify_shops;
create policy cvl_shopify_all on shopify_shops to cvl_shopify
  using (true) with check (shopify_app.is_shopify_origin(workspace_id));
drop policy if exists cvl_shopify_all on shopify_sessions;
create policy cvl_shopify_all on shopify_sessions to cvl_shopify using (true) with check (true);

grant select, delete on workspaces to cvl_shopify;
grant insert (id, name, public_key, secret_key, created_at, site_url, timezone, origin) on workspaces to cvl_shopify;
grant update (replay_enabled, heatmap_enabled) on workspaces to cvl_shopify;
drop policy if exists cvl_shopify_insert on workspaces;
create policy cvl_shopify_insert on workspaces for insert to cvl_shopify with check (origin = 'shopify');
drop policy if exists cvl_shopify_own on workspaces;
create policy cvl_shopify_own on workspaces for select to cvl_shopify using (origin = 'shopify');
drop policy if exists cvl_shopify_update on workspaces;
create policy cvl_shopify_update on workspaces for update to cvl_shopify
  using (shopify_app.is_shop_workspace(id)) with check (shopify_app.is_shop_workspace(id));
drop policy if exists cvl_shopify_delete on workspaces;
create policy cvl_shopify_delete on workspaces for delete to cvl_shopify using (origin = 'shopify');

grant select, insert on funnels to cvl_shopify;
grant insert on stages, event_mappings to cvl_shopify;
drop policy if exists cvl_shopify_insert on funnels;
create policy cvl_shopify_insert on funnels for insert to cvl_shopify with check (shopify_app.is_shopify_origin(workspace_id));
drop policy if exists cvl_shopify_own on funnels;
create policy cvl_shopify_own on funnels for select to cvl_shopify using (shopify_app.is_shopify_origin(workspace_id));
drop policy if exists cvl_shopify_insert on stages;
create policy cvl_shopify_insert on stages for insert to cvl_shopify with check (shopify_app.funnel_is_shopify(funnel_id));
drop policy if exists cvl_shopify_insert on event_mappings;
create policy cvl_shopify_insert on event_mappings for insert to cvl_shopify with check (shopify_app.is_shopify_origin(workspace_id));

grant insert on workspace_members to cvl_shopify;
drop policy if exists cvl_shopify_own on workspace_members;
create policy cvl_shopify_own on workspace_members for insert to cvl_shopify
  with check (shopify_app.is_shop_workspace(workspace_id));

grant select on billing_accounts to cvl_shopify;
grant update (owner_user_id, plan, billing_source) on billing_accounts to cvl_shopify;
drop policy if exists cvl_shopify_own on billing_accounts;
create policy cvl_shopify_own on billing_accounts to cvl_shopify
  using (shopify_app.is_shop_account(id))
  with check (shopify_app.is_shop_account(id) and (plan is null or plan = 'free'));

grant select (workspace_id, occurred_at, is_internal, event_key) on events_v2 to cvl_shopify;
drop policy if exists cvl_shopify_own on events_v2;
create policy cvl_shopify_own on events_v2 for select to cvl_shopify using (shopify_app.is_shop_workspace(workspace_id));
