set local lock_timeout = '3s';

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select (workspace_id, session_id, path) on table public.session_paths to cvl_cron;
  end if;
end $$;
