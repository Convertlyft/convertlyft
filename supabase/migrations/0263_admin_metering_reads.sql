create or replace function admin_private.metering_coverage_rows(p_since date)
returns table (vendor text, day date, window_start timestamptz, window_end timestamptz,
               has_counter boolean, first_reading boolean, vendor_reported_usd numeric,
               recorded_usd numeric, estimated_usd numeric, calls integer, unpriced_calls integer,
               unpriced_by_feature jsonb, coverage_pct numeric, unmetered_usd numeric,
               alerted boolean, computed_at timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
#variable_conflict use_column
begin
  return query
    select m.vendor, m.day, m.window_start, m.window_end,
           m.vendor_counter is not null,
           (select e.vendor_counter from public.metering_coverage e
             where e.vendor = m.vendor and e.window_end < m.window_end
             order by e.window_end desc limit 1) is null,
           m.vendor_reported_usd::numeric, m.recorded_usd::numeric, m.estimated_usd::numeric,
           m.calls, m.unpriced_calls, m.unpriced_by_feature, m.coverage_pct::numeric,
           m.unmetered_usd::numeric, m.alerted, m.computed_at
      from public.metering_coverage m
     where m.day >= p_since
     order by m.day desc, m.vendor, m.window_end desc;
end $$;
revoke all on function admin_private.metering_coverage_rows(date) from public;

create or replace function admin_private.metering_gate(p_rows integer)
returns table (vendor text, rows_seen integer, rows_with_figure integer, min_coverage_pct numeric,
               first_day date, last_day date)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
#variable_conflict use_column
begin
  return query
    select p.vendor,
           count(l.day)::integer,
           count(l.coverage_pct)::integer,
           min(l.coverage_pct)::numeric,
           min(l.day),
           max(l.day)
      from (values ('openrouter'), ('dataforseo')) as p(vendor)
      left join lateral (
        select c.day, c.coverage_pct
          from public.metering_coverage c
         where c.vendor = p.vendor
         order by c.window_end desc
         limit greatest(1, least(coalesce(p_rows, 14), 366))
      ) l on true
     group by p.vendor
     order by p.vendor desc;
end $$;
revoke all on function admin_private.metering_gate(integer) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function admin_private.metering_coverage_rows(date) from anon, authenticated';
    execute 'revoke all on function admin_private.metering_gate(integer) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function admin_private.metering_coverage_rows(date) from service_role';
    execute 'revoke all on function admin_private.metering_gate(integer) from service_role';
  end if;
end $$;

grant execute on function admin_private.metering_coverage_rows(date) to cvl_admin;
grant execute on function admin_private.metering_gate(integer) to cvl_admin;
