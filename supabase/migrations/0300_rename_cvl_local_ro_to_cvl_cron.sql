do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro')
     and not exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    alter role cvl_local_ro rename to cvl_cron;
  end if;
end $$;
