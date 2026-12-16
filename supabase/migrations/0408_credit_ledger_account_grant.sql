alter table public.credit_ledger add column if not exists account_grant boolean not null default false;

create or replace function public.credit_ledger_account_grant() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.account_grant := new.entry_type = 'grant' and new.workspace_id is null;
  return new;
end $$;
revoke all on function public.credit_ledger_account_grant() from public;
do $r$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.credit_ledger_account_grant() from anon, authenticated;
  end if;
end $r$;

do $t$ begin
  if not exists (select 1 from pg_trigger where tgname = 'credit_ledger_account_grant_trg' and not tgisinternal) then
    create trigger credit_ledger_account_grant_trg before insert on public.credit_ledger
      for each row execute function public.credit_ledger_account_grant();
  end if;
end $t$;

create or replace function public.credit_ledger_append_only() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from billing_accounts where id = old.billing_account_id) then
      return old;
    end if;
    raise exception 'credit_ledger is append-only: a posted receipt cannot be deleted'
      using errcode = 'restrict_violation';
  end if;
  if old.workspace_id is not null and new.workspace_id is null
     and not exists (select 1 from workspaces where id = old.workspace_id)
     and (new.id, new.billing_account_id, new.entry_type, new.amount, new.action, new.actor_user_id,
          new.period, new.balance_after, new.created_at, new.seq, new.expires_at, new.clawback_of, new.reason,
          new.account_grant)
         is not distinct from
         (old.id, old.billing_account_id, old.entry_type, old.amount, old.action, old.actor_user_id,
          old.period, old.balance_after, old.created_at, old.seq, old.expires_at, old.clawback_of, old.reason,
          old.account_grant) then
    return new;
  end if;
  raise exception 'credit_ledger is append-only: a posted receipt cannot be changed'
    using errcode = 'restrict_violation';
end $$;

alter table public.credit_ledger disable trigger credit_ledger_append_only_trg;
update public.credit_ledger set account_grant = true
 where entry_type = 'grant' and workspace_id is null and not account_grant;
alter table public.credit_ledger enable trigger credit_ledger_append_only_trg;

create unique index if not exists credit_ledger_one_account_grant_idx
  on public.credit_ledger (billing_account_id, period) where account_grant;
drop index if exists public.credit_ledger_one_account_grant_per_period_idx;
