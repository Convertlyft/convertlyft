alter table admin_platform_counters drop constraint if exists admin_platform_counters_metric_check;
alter table admin_platform_counters add constraint admin_platform_counters_metric_check
  check (metric in ('events', 'signups', 'events_public', 'visits_public', 'websites_public', 'audits_public'));

create or replace function admin_refresh_public_counters() returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_events bigint;
  v_visits bigint;
  v_websites bigint;
  v_audits bigint;
begin
  if exists (select 1 from admin_platform_counters
              where metric = 'events_public' and updated_at >= date_trunc('hour', now())) then
    return;
  end if;
  with recursive customer as (
    select r.entity_id as workspace_id
      from admin_entity_registry r
      left join admin_workspace_overrides o on o.workspace_id = r.entity_id
     where r.kind = 'workspace'
       and (coalesce(o.treat_as_customer, false) or not coalesce(public.is_internal_account(r.owner_user_id), false))
  ),
  not_ours as (
    select public_counter_host(w.site_url) as host from workspaces w
     where w.site_url is not null and not exists (select 1 from customer c where c.workspace_id = w.id)
  ),
  done as (
    select x.* from (
      select public_counter_host(r.start_url) as host, r.tenant,
             case when r.started_at ~ '^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d' and pg_input_is_valid(left(r.started_at, 19), 'timestamp')
                  then left(r.started_at, 19)::timestamp end as started
        from spider.runs r
       where r.status = 'done'
         and (r.tenant = '__public_scan__'
              or (case when r.tenant ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then r.tenant::uuid end in (select workspace_id from customer)))) x
     where x.host is not null and not public_counter_test_host(x.host) and x.host not in (select host from not_ours where host is not null)
  ),
  scan as (
    select host, started, row_number() over (partition by host order by started nulls last) as n,
           count(*) over (partition by host) as runs
      from done where tenant = '__public_scan__'
  ),
  walk as (
    select host, n, started as anchor, 1 as counted from scan where n = 1 and runs > 1
    union all
    select s.host, s.n,
           case when s.started is null or w.anchor is null or s.started - w.anchor >= interval '24 hours' then s.started else w.anchor end,
           case when s.started is null or w.anchor is null or s.started - w.anchor >= interval '24 hours' then 1 else 0 end
      from walk w join scan s on s.host = w.host and s.n = w.n + 1
  )
  select (select coalesce(sum(l.events), 0) from admin_workspace_lifetime l join customer c using (workspace_id)),
         (select count(*) from (select distinct h.workspace_id, v.hash
                                  from admin_hourly h join customer c using (workspace_id)
                                  cross join lateral unnest(h.session_ids) as v(hash)) x),
         (select count(*) from (select host from done
                                union
                                select public_counter_host(w.site_url) from workspaces w join customer c on c.workspace_id = w.id) h
           where host is not null and not public_counter_test_host(host)),
         (select count(*) from scan where runs = 1) + (select coalesce(sum(counted), 0) from walk)
       + (select count(*) from done where tenant <> '__public_scan__')
       + (select count(*) from seo_audit_runs a join customer c using (workspace_id)
           where a.provider = 'dataforseo' and a.status = 'done')
    into v_events, v_visits, v_websites, v_audits;

  insert into admin_platform_counters as p (metric, value, updated_at)
  values ('events_public', v_events, now()), ('visits_public', v_visits, now()),
         ('websites_public', v_websites, now()), ('audits_public', v_audits, now())
  on conflict (metric) do update set value = greatest(p.value, excluded.value), updated_at = excluded.updated_at;
end $$;

create or replace function public_counter_host(u text) returns text
language sql immutable set search_path = public, pg_temp
as $$
  select nullif(regexp_replace(
           substring(lower(btrim(u)) from '^(?:[a-z][a-z0-9+.-]*://)?(?:[^/?#@]*@)?([^/?#:]+)'),
           '^www\.|\.$', '', 'g'), '')
$$;

create or replace function public_counter_test_host(h text) returns boolean
language sql immutable set search_path = public, pg_temp
as $$
  select h = 'convertlyft.example' or h like '%.convertlyft.example'
      or h = 'httpbin.org'
      or h in ('localhost', '127.0.0.1')
      or h ~ '(^|\.)example(\.[a-z]+)*$'
      or h ~ '\.(test|invalid|localhost|local)$'
$$;

revoke all on function admin_refresh_public_counters() from public;
revoke all on function public_counter_host(text) from public;
revoke all on function public_counter_test_host(text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function admin_refresh_public_counters() from anon, authenticated;
    revoke all on function public_counter_host(text) from anon, authenticated;
    revoke all on function public_counter_test_host(text) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function admin_refresh_public_counters() from service_role;
    revoke all on function public_counter_host(text) from service_role;
    revoke all on function public_counter_test_host(text) from service_role;
  end if;
end $$;
