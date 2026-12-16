set local lock_timeout = '3s';
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_proto_ro') then
    grant execute on function public.cvl_platform_day_spend() to cvl_proto_ro;
  end if;
end $$;
