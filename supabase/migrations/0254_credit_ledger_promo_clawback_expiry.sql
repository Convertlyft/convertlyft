alter table public.credit_ledger add column if not exists seq bigint generated always as identity;
alter table public.credit_ledger add column if not exists expires_at timestamptz;
alter table public.credit_ledger add column if not exists clawback_of uuid references public.credit_ledger (id);
alter table public.credit_ledger add column if not exists reason text;

alter table public.credit_ledger drop constraint if exists credit_ledger_entry_type_check;
alter table public.credit_ledger
  add constraint credit_ledger_entry_type_check
  check (entry_type in ('grant', 'topup', 'spend', 'expire', 'promo', 'clawback'));

alter table public.credit_ledger drop constraint if exists credit_ledger_sign_matches_type;
alter table public.credit_ledger
  add constraint credit_ledger_sign_matches_type
  check ((entry_type in ('spend', 'expire', 'clawback')) = (amount < 0));

alter table public.credit_ledger drop constraint if exists credit_ledger_expiry_only_on_grants;
alter table public.credit_ledger
  add constraint credit_ledger_expiry_only_on_grants
  check (expires_at is null or entry_type in ('grant', 'promo'));

alter table public.credit_ledger drop constraint if exists credit_ledger_clawback_of_only_on_clawback;
alter table public.credit_ledger
  add constraint credit_ledger_clawback_of_only_on_clawback
  check (clawback_of is null or entry_type = 'clawback');

alter table public.credit_ledger drop constraint if exists credit_ledger_reason_length;
alter table public.credit_ledger
  add constraint credit_ledger_reason_length
  check (reason is null or length(reason) between 1 and 500);

create index if not exists credit_ledger_clawback_of_idx
  on public.credit_ledger (clawback_of) where clawback_of is not null;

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
          new.period, new.balance_after, new.created_at, new.seq, new.expires_at, new.clawback_of, new.reason)
         is not distinct from
         (old.id, old.billing_account_id, old.entry_type, old.amount, old.action, old.actor_user_id,
          old.period, old.balance_after, old.created_at, old.seq, old.expires_at, old.clawback_of, old.reason) then
    return new;
  end if;
  raise exception 'credit_ledger is append-only: a posted receipt cannot be changed'
    using errcode = 'restrict_violation';
end $$;

create or replace function public.cvl_credit_buckets(acct uuid)
returns table (entry_id uuid, entry_type text, action text, period text, created_at timestamptz,
               expires_at timestamptz, amount bigint, remaining bigint)
language plpgsql stable set search_path = '' as $$
declare
  r record;
  ids uuid[] := '{}';
  kinds text[] := '{}';
  acts text[] := '{}';
  pers text[] := '{}';
  cats timestamptz[] := '{}';
  exps timestamptz[] := '{}';
  amts bigint[] := '{}';
  rems bigint[] := '{}';
  seqs bigint[] := '{}';
  debt bigint := 0;
  need bigint;
  take bigint;
  i int;
  n int;
begin
  for r in
    select l.id, l.entry_type, l.action, l.period, l.created_at, l.seq, l.amount, l.clawback_of,
           case when l.entry_type = 'grant'
                then coalesce(l.expires_at,
                              ((l.period || '-01')::date + interval '1 month')::timestamp at time zone 'UTC')
                else l.expires_at end as eff_exp
      from public.credit_ledger l
     where l.billing_account_id = acct
     order by l.created_at, l.seq
  loop
    if r.amount > 0 then
      take := least(debt, r.amount);
      debt := debt - take;
      ids := array_append(ids, r.id); kinds := array_append(kinds, r.entry_type);
      acts := array_append(acts, r.action); pers := array_append(pers, r.period);
      cats := array_append(cats, r.created_at); exps := array_append(exps, r.eff_exp);
      amts := array_append(amts, r.amount); rems := array_append(rems, r.amount - take);
      seqs := array_append(seqs, r.seq);
    else
      need := -r.amount;
      if r.entry_type = 'clawback' and r.clawback_of is not null then
        i := array_position(ids, r.clawback_of);
        if i is not null then
          take := least(need, rems[i]);
          rems[i] := rems[i] - take;
          need := need - take;
        end if;
      end if;
      if need > 0 then
        for i in
          select s.i from generate_subscripts(rems, 1) as s(i)
           where rems[s.i] > 0
           order by (kinds[s.i] = 'topup'), exps[s.i] nulls last, cats[s.i], seqs[s.i]
        loop
          take := least(need, rems[i]);
          rems[i] := rems[i] - take;
          need := need - take;
          exit when need = 0;
        end loop;
      end if;
      debt := debt + need;
    end if;
  end loop;

  n := coalesce(array_length(ids, 1), 0);
  for i in 1 .. n loop
    entry_id := ids[i]; entry_type := kinds[i]; action := acts[i]; period := pers[i];
    created_at := cats[i]; expires_at := exps[i]; amount := amts[i]; remaining := rems[i];
    return next;
  end loop;
end $$;

create or replace function public.cvl_lock_billing_account(acct uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  has_plan boolean;
begin
  select a.plan is not null into has_plan from public.billing_accounts a where a.id = acct for update;
  return has_plan;
end $$;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.cvl_credit_buckets(uuid)',
    'public.cvl_lock_billing_account(uuid)'
  ] loop
    execute format('revoke execute on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke execute on function %s from anon, authenticated', fn);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant execute on function public.cvl_credit_buckets(uuid) to cvl_dashboard;
    grant execute on function public.cvl_lock_billing_account(uuid) to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant select, insert on table public.credit_ledger to cvl_admin;
    grant select (plan, owner_user_id) on table public.billing_accounts to cvl_admin;
    grant execute on function public.cvl_credit_buckets(uuid) to cvl_admin;
    grant execute on function public.cvl_lock_billing_account(uuid) to cvl_admin;
  end if;
end $$;

comment on function public.cvl_post_metered_spend(uuid, bigint, text) is
  'THE one debit entry point (0245, unchanged by 0254): debit N credits from the account of site ws for '
  'reason `what`. Locks the account, posts a spend in the UTC month, may go below zero. Spend order is '
  'applied on read by cvl_credit_buckets; cvl_spend_block pauses new metered work at a balance <= 0.';
comment on function public.cvl_credit_buckets(uuid) is
  'Every credit an account was given and what is left of it, with debits charged soonest-expiring '
  'first and top-ups last (0254). The spend order lives here, so it holds for every writer.';
