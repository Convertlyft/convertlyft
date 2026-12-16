do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select on table public.change_readings, public.loop_verdicts to cvl_dashboard;
  end if;
end $$;
