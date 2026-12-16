do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select on table public.wb_visitor_day, public.wb_visitor_day_state, public.wb_visitor_day_dirty to cvl_dashboard;
  end if;
end $$;
