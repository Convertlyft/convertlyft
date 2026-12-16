set lock_timeout = '3s';
set statement_timeout = '60s';

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select on table public.seo_gsc_query_day to cvl_dashboard;
    grant select on table public.seo_gsc_queries_snapshot to cvl_dashboard;
    grant select on table public.seo_gsc_queries to cvl_dashboard;
    grant select on table public.gsc_url_inspections to cvl_dashboard;
  end if;
end $$;
