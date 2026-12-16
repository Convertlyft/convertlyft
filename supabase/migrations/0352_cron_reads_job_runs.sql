do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    execute 'grant select on public.job_runs to cvl_cron';
  end if;
end $$;
