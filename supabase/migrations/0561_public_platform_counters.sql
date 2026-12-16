alter table admin_platform_counters drop constraint if exists admin_platform_counters_metric_check;
alter table admin_platform_counters add constraint admin_platform_counters_metric_check
  check (metric in ('events', 'signups', 'events_public', 'visits_public'));

create or replace function admin_refresh_public_counters() returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_events bigint;
  v_visits bigint;
begin
  if exists (select 1 from admin_platform_counters
              where metric = 'events_public' and updated_at >= date_trunc('hour', now())) then
    return;
  end if;
  with customer as (
    select r.entity_id as workspace_id
      from admin_entity_registry r
      left join admin_workspace_overrides o on o.workspace_id = r.entity_id
     where r.kind = 'workspace'
       and (coalesce(o.treat_as_customer, false) or not coalesce(public.is_internal_account(r.owner_user_id), false))
  )
  select (select coalesce(sum(l.events), 0) from admin_workspace_lifetime l join customer c using (workspace_id)),
         (select count(*) from (select distinct h.workspace_id, v.hash
                                  from admin_hourly h join customer c using (workspace_id)
                                  cross join lateral unnest(h.session_ids) as v(hash)) x)
    into v_events, v_visits;
  insert into admin_platform_counters as p (metric, value, updated_at)
  values ('events_public', v_events, now()), ('visits_public', v_visits, now())
  on conflict (metric) do update set value = greatest(p.value, excluded.value), updated_at = excluded.updated_at;
end $$;

create or replace function admin_refresh_lifetime(p_ws uuid[]) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  insert into admin_workspace_lifetime as l (workspace_id, events, first_hour, last_hour, updated_at)
  select h.workspace_id, sum(h.events), min(h.hour), max(h.hour), now()
    from admin_hourly h
   where p_ws is null or h.workspace_id = any (p_ws)
   group by h.workspace_id
  on conflict (workspace_id) do update set
    events = l.events_base + excluded.events, first_hour = excluded.first_hour,
    last_hour = excluded.last_hour, updated_at = now();
  update admin_platform_counters
     set value = (select coalesce(sum(events), 0) from admin_workspace_lifetime), updated_at = now()
   where metric = 'events';
  begin
    perform admin_refresh_public_counters();
  exception when others then
    raise warning 'admin_refresh_public_counters: %', sqlerrm;
  end;
end $$;

revoke all on function admin_refresh_public_counters() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function admin_refresh_public_counters() from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function admin_refresh_public_counters() from service_role;
  end if;
end $$;
