do $$
declare
  r text;
begin
  perform set_config('lock_timeout', '5s', true);
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema public from %I', r);
      execute format('revoke all on all sequences in schema public from %I', r);
      execute format('alter default privileges for role postgres in schema public revoke all on tables from %I', r);
      execute format('alter default privileges for role postgres in schema public revoke all on sequences from %I', r);
      execute format('alter default privileges for role postgres in schema public revoke execute on functions from %I', r);
      if to_regnamespace('storage') is not null then
        execute format('alter default privileges for role postgres in schema storage revoke all on tables from %I', r);
        execute format('alter default privileges for role postgres in schema storage revoke all on sequences from %I', r);
        execute format('alter default privileges for role postgres in schema storage revoke execute on functions from %I', r);
      end if;
    end if;
  end loop;
end $$;

do $$
begin
  revoke all on function public.cvl_credits_for_usd(numeric) from public;
  revoke all on function public.credit_ledger_append_only() from public;
  revoke all on function public.fix_ledger_append_only() from public;
  revoke all on function public.stripe_events_append_only() from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.cvl_credits_for_usd(numeric) from anon;
    revoke execute on function public.credit_ledger_append_only() from anon;
    revoke execute on function public.fix_ledger_append_only() from anon;
    revoke execute on function public.stripe_events_append_only() from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke execute on function public.cvl_credits_for_usd(numeric) from authenticated;
    revoke execute on function public.credit_ledger_append_only() from authenticated;
    revoke execute on function public.fix_ledger_append_only() from authenticated;
    revoke execute on function public.stripe_events_append_only() from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.cvl_credits_for_usd(numeric) to service_role;
    grant execute on function public.credit_ledger_append_only() to service_role;
    grant execute on function public.fix_ledger_append_only() to service_role;
    grant execute on function public.stripe_events_append_only() to service_role;
  end if;
end $$;
