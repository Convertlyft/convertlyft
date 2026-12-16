set local lock_timeout = '3s';

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select (workspace_id, fingerprint, source, predicted, truth, truth_at) on table public.error_owner_predictions to cvl_cron;
  end if;
end $$;
