do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant select (action) on public.credit_ledger to cvl_local_ro;
  end if;
end $$;
