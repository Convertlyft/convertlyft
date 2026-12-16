do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    return;
  end if;
  grant select, insert, delete on table public.seo_gsc_queries to cvl_local_ro;
end $$;
