set local lock_timeout = '3s';
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select (truth_by) on table public.error_owner_predictions to cvl_cron;
  end if;
end $$;
