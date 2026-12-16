do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.platform_spend_holds to cvl_eraser;
  end if;
end $$;
