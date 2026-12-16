do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') and to_regclass('public.rollup_hour') is not null then
    grant select (workspace_id, grain, hour, latest), update (latest) on table public.rollup_hour to cvl_eraser;
  end if;
end $$;
