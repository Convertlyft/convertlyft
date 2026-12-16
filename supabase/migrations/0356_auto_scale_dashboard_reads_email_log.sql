do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select on lifecycle_email_log to cvl_dashboard;
  end if;
end $$;
