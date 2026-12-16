create or replace function public.billing_accounts_auto_scale_cap_on_free() returns trigger
language plpgsql set search_path = '' as $$
begin
  if coalesce(new.plan, 'free') = 'free' and coalesce(old.plan, 'free') <> 'free' then
    new.auto_scale_cap_usd := null;
  end if;
  return new;
end $$;
revoke all on function public.billing_accounts_auto_scale_cap_on_free() from public;

do $m$
begin
  if not exists (select 1 from pg_trigger where tgname = 'billing_accounts_auto_scale_cap_on_free_trg' and not tgisinternal) then
    create trigger billing_accounts_auto_scale_cap_on_free_trg
      before update of plan on public.billing_accounts
      for each row execute function public.billing_accounts_auto_scale_cap_on_free();
  end if;
end $m$;
