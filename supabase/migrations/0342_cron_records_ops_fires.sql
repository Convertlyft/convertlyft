do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    execute 'grant insert on public.ops_alert_fires to cvl_cron';
  end if;
end $$;
