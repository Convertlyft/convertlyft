set local lock_timeout = '2s';

create table if not exists public.platform_spend_holds (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces (id) on delete cascade,
  usd_max      numeric not null check (usd_max > 0),
  created_at   timestamptz not null default now()
);
create index if not exists platform_spend_holds_created_at_idx on public.platform_spend_holds (created_at);
alter table public.platform_spend_holds enable row level security;
revoke all on table public.platform_spend_holds from public;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role', 'cvl_cron', 'cvl_dashboard'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on table public.platform_spend_holds from %I', r);
    end if;
  end loop;
end $$;

create or replace function public.cvl_hold_platform_spend(ws uuid, usd_max numeric, platform_cap_usd numeric default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  held numeric;
  hold_id uuid;
begin
  if public.cvl_account_suspension(ws) is not null then
    return pg_catalog.jsonb_build_object('block', 'suspended');
  end if;
  if usd_max is null or usd_max <= 0 then
    return pg_catalog.jsonb_build_object('block', 'platform');
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('cvl_platform_spend_holds', 0));
  select coalesce(pg_catalog.sum(h.usd_max), 0) into held
    from public.platform_spend_holds h where h.created_at > pg_catalog.now() - interval '15 minutes';
  if public.cvl_platform_day_spend() + held + usd_max > coalesce(platform_cap_usd, 20) then
    return pg_catalog.jsonb_build_object('block', 'platform');
  end if;
  insert into public.platform_spend_holds (workspace_id, usd_max) values (ws, usd_max)
    returning id into hold_id;
  return pg_catalog.jsonb_build_object('hold', hold_id);
end
$$;

create or replace function public.cvl_release_platform_spend(hold uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  delete from public.platform_spend_holds h where h.id = hold or h.created_at < pg_catalog.now() - interval '1 day';
$$;

comment on function public.cvl_hold_platform_spend(uuid, numeric, numeric) is
  'CVL-391: {"block":"suspended"|"platform"} or {"hold":id}. The day spend + live holds + usd_max within the cap, under one xact advisory lock.';

do $$
declare
  fn text;
  r text;
begin
  foreach fn in array array['public.cvl_hold_platform_spend(uuid, numeric, numeric)', 'public.cvl_release_platform_spend(uuid)'] loop
    execute format('revoke execute on function %s from public', fn);
    foreach r in array array['anon', 'authenticated', 'service_role'] loop
      if exists (select 1 from pg_roles where rolname = r) then
        execute format('revoke execute on function %s from %I', fn, r);
      end if;
    end loop;
    if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
      execute format('grant execute on function %s to cvl_cron', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
      execute format('grant execute on function %s to cvl_dashboard', fn);
    end if;
  end loop;
end $$;
