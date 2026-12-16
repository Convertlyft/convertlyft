set local lock_timeout = '3s';
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_ask_worker') then
    grant execute on function public.cvl_hold_platform_spend(uuid, numeric, numeric) to cvl_ask_worker;
    grant execute on function public.cvl_release_platform_spend(uuid) to cvl_ask_worker;
  end if;
end $$;
