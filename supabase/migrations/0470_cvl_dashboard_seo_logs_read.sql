do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select on table public.seo_log_coverage, public.seo_log_hits_daily to cvl_dashboard;
  end if;
end $$;
