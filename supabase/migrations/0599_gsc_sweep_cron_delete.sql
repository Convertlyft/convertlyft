do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant delete on table public.gsc_page_day, public.seo_gsc_query_day to cvl_cron;
  end if;
end $$;
