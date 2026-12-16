do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') and to_regclass('public.rollup_local_day') is not null then
    grant select (workspace_id, grain, ids, latest), update (ids, latest) on table public.rollup_local_day to cvl_eraser;
  end if;
end $$;
