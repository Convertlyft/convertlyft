do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.digest_email_prefs to cvl_dashboard;
  end if;
end $$;
