set lock_timeout = '3s';
set statement_timeout = '30s';

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select (id, workspace_id, ran_at, dismissed_at, before, after) on table public.error_backfill_runs to cvl_cron;
  end if;
end $$;
