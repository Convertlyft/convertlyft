create or replace function public.lock_events_v2_partitions()
returns integer
language plpgsql
set search_path = ''
set lock_timeout = '5s'
as $$
declare
  part record;
  n integer := 0;
begin
  for part in
    select c.oid::regclass as rel, c.relrowsecurity as rls
      from pg_catalog.pg_inherits i
      join pg_catalog.pg_class c on c.oid = i.inhrelid
     where i.inhparent = 'public.events_v2'::regclass
       and (not c.relrowsecurity
            or exists (select 1 from pg_catalog.aclexplode(c.relacl) a
                        where a.grantee = 0
                           or a.grantee in (select r.oid from pg_catalog.pg_roles r
                                             where r.rolname in ('anon', 'authenticated'))))
     order by 1
  loop
    if not part.rls then
      execute format('alter table %s enable row level security', part.rel);
    end if;
    execute format('revoke all on table %s from public', part.rel);
    if exists (select 1 from pg_catalog.pg_roles where rolname = 'anon') then
      execute format('revoke all on table %s from anon', part.rel);
    end if;
    if exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticated') then
      execute format('revoke all on table %s from authenticated', part.rel);
    end if;
    n := n + 1;
  end loop;
  return n;
end
$$;

create or replace function public.run_partman_maintenance()
returns void
language plpgsql
as $$
begin
  perform partman.run_maintenance();
  perform public.lock_events_v2_partitions();
end
$$;

do $$
begin
  revoke all on function public.lock_events_v2_partitions() from public;
  revoke all on function public.run_partman_maintenance() from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.lock_events_v2_partitions() from anon;
    revoke execute on function public.run_partman_maintenance() from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke execute on function public.lock_events_v2_partitions() from authenticated;
    revoke execute on function public.run_partman_maintenance() from authenticated;
  end if;
end $$;

do $$
begin
  perform set_config('lock_timeout', '5s', true);

  alter table public.oauth_clients enable row level security;
  alter table public.oauth_authorization_codes enable row level security;
  alter table public.seo_ai_policy_ack enable row level security;

  revoke all on table public.oauth_clients, public.oauth_authorization_codes, public.seo_ai_policy_ack from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.oauth_clients, public.oauth_authorization_codes, public.seo_ai_policy_ack from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on table public.oauth_clients, public.oauth_authorization_codes, public.seo_ai_policy_ack from authenticated;
  end if;

  perform public.lock_events_v2_partitions();
end $$;

do $$
begin
  if to_regclass('cron.job') is not null
     and to_regprocedure('partman.run_maintenance(text,boolean,boolean)') is not null then
    perform cron.schedule('partman-maintenance', '0 3 * * *', 'select public.run_partman_maintenance()');
  end if;
end $$;
