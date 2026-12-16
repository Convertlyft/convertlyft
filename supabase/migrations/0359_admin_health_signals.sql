create or replace function admin_private.health_signals(p_since timestamptz)
returns table (kind text, subject text, calls bigint, failed bigint, auth_failed bigint, last_at timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
begin
  return query
    select 'vendor'::text, v.vendor::text, count(*)::bigint,
           (count(*) filter (where v.status is distinct from 'ok'))::bigint,
           (count(*) filter (where v.status in ('http_401', 'http_403')))::bigint,
           max(v.created_at)
      from public.vendor_calls v
     where v.created_at >= p_since
     group by v.vendor;
  return query
    select 'ingest'::text, null::text, null::bigint, null::bigint, null::bigint,
           (select max(e.received_at) from public.events_v2 e where e.received_at > now() - interval '2 hours');
end $$;
revoke all on function admin_private.health_signals(timestamptz) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function admin_private.health_signals(timestamptz) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function admin_private.health_signals(timestamptz) from service_role';
  end if;
end $$;

grant execute on function admin_private.health_signals(timestamptz) to cvl_admin;
