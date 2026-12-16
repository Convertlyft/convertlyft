create or replace function cvl_site_day_spend(ws uuid, day date default null) returns numeric
language sql stable security definer set search_path = '' as $$
  with site as (
    select coalesce(nullif(trim(w.timezone), ''), 'UTC') as tz from public.workspaces w where w.id = ws
  ), d as (
    select coalesce(day, (now() at time zone s.tz)::date) as day, s.tz from site s
  )
  select coalesce((
    select greatest(
      coalesce((select sum(r.cost_usd) from public.operator_runs r where r.workspace_id = ws and r.run_date = d.day), 0),
      coalesce((select sum(v.cost_usd) from public.vendor_calls v
                 where v.workspace_id = ws
                   and v.created_at >= (d.day::timestamp at time zone d.tz)
                   and v.created_at <  ((d.day + 1)::timestamp at time zone d.tz)), 0)
    ) from d
  ), 0)
$$;

comment on function cvl_site_day_spend(uuid, date) is
  'The site''s paid-work spend in USD for one of its own calendar days (today when day is null): the greater of its operator_runs and vendor_calls sums (0276). The per-site daily valve and the usage panel read this and nothing else.';

do $$
begin
  revoke all on function cvl_site_day_spend(uuid, date) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function cvl_site_day_spend(uuid, date) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant execute on function cvl_site_day_spend(uuid, date) to cvl_local_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant execute on function cvl_site_day_spend(uuid, date) to cvl_dashboard;
  end if;
end $$;
