do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant select on table public.workspace_stats to cvl_local_ro;
  end if;
end $$;
