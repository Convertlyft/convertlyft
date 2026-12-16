do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    if to_regclass('public.rollup_hour') is not null then
      grant select (ids), update (ids) on table public.rollup_hour to cvl_eraser;
    end if;
    if to_regclass('public.rollup_session_hour') is not null then
      grant select (ids), update (ids) on table public.rollup_session_hour to cvl_eraser;
    end if;
  end if;
end $$;
