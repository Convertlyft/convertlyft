set local lock_timeout = '3s';

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke insert on table public.rollup_daily_dirty from cvl_cron;
    grant insert (workspace_id, day) on table public.rollup_daily_dirty to cvl_cron;
  end if;
end $$;
