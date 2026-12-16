set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant execute on function public.cvl_page_type_by_url(text, boolean) to cvl_cron;
  end if;
end $$;
