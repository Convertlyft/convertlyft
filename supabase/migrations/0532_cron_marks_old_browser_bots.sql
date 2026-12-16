set local lock_timeout = '3s';

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant update (likely_bot) on table public.sessions to cvl_cron;
    grant insert, update (marked_at) on table public.rollup_daily_dirty to cvl_cron;
  end if;
end $$;
