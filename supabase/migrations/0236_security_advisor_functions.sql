do $$
declare
  fn text;
begin
  if to_regprocedure('public.seo_site_access_forget_secret()') is not null then
    revoke execute on function public.seo_site_access_forget_secret() from public;
    begin
      revoke execute on function public.seo_site_access_forget_secret() from anon, authenticated;
    exception when undefined_object then
      null;
    end;
  end if;

  foreach fn in array array[
    'public.seed_owner_memberships(text)',
    'public.backfill_orphan_workspace_owners(text)',
    'public.fix_ledger_append_only()',
    'public.credit_ledger_append_only()',
    'public.stripe_events_append_only()'
  ] loop
    if to_regprocedure(fn) is not null then
      execute format('alter function %s set search_path = public, pg_temp', fn);
    end if;
  end loop;

  if to_regprocedure('public.run_partman_maintenance()') is not null then
    alter function public.run_partman_maintenance() set search_path = public, partman, pg_temp;
  end if;
end $$;
