alter table public.credit_ledger add column if not exists vendor_call_id bigint;
alter table public.credit_ledger add column if not exists refund_of uuid references public.credit_ledger (id);

alter table public.credit_ledger drop constraint if exists credit_ledger_entry_type_check;
alter table public.credit_ledger
  add constraint credit_ledger_entry_type_check
  check (entry_type in ('grant', 'topup', 'spend', 'expire', 'promo', 'clawback', 'refund'));

alter table public.credit_ledger drop constraint if exists credit_ledger_refund_of_only_on_refund;
alter table public.credit_ledger
  add constraint credit_ledger_refund_of_only_on_refund check ((refund_of is not null) = (entry_type = 'refund'));
alter table public.credit_ledger drop constraint if exists credit_ledger_vendor_call_only_on_spend;
alter table public.credit_ledger
  add constraint credit_ledger_vendor_call_only_on_spend check (vendor_call_id is null or entry_type = 'spend');

create unique index if not exists credit_ledger_one_spend_per_vendor_call_idx
  on public.credit_ledger (vendor_call_id) where vendor_call_id is not null;
create unique index if not exists credit_ledger_one_refund_per_spend_idx
  on public.credit_ledger (refund_of) where refund_of is not null;

create or replace function public.cvl_post_metered_spend(ws uuid, credits bigint, what text, call bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  acct uuid;
begin
  if ws is null or credits is null or credits <= 0 then
    return;
  end if;
  select w.billing_account_id into acct from public.workspaces w where w.id = ws;
  if acct is null then
    return;
  end if;
  perform 1 from public.billing_accounts a where a.id = acct for update;
  insert into public.credit_ledger
         (billing_account_id, workspace_id, entry_type, amount, action, actor_user_id, period, balance_after, vendor_call_id)
  select acct, ws, 'spend', -credits, left(what, 64), null,
         to_char(now() at time zone 'UTC', 'YYYY-MM'), coalesce(sum(l.amount), 0) - credits, call
    from public.credit_ledger l where l.billing_account_id = acct;
end $$;

create or replace function vendor_calls_meter_credits() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  before_usd numeric;
  credits bigint;
begin
  if new.account_id is null and new.workspace_id is not null then
    select w.billing_account_id into new.account_id from public.workspaces w where w.id = new.workspace_id;
  end if;
  if new.workspace_id is not null and new.cost_usd is not null and new.cost_usd > 0
     and new.billed_to = 'account' then
    if new.action_id is null then
      credits := public.cvl_credits_for_usd(new.cost_usd, new.account_id);
    else
      select coalesce(sum(v.cost_usd), 0) into before_usd from public.vendor_calls v
       where v.action_id = new.action_id and v.billed_to = 'account' and v.cost_usd > 0;
      credits := public.cvl_credits_for_usd(before_usd + new.cost_usd, new.account_id)
               - public.cvl_credits_for_usd(before_usd, new.account_id);
    end if;
    perform public.cvl_post_metered_spend(new.workspace_id, credits, new.feature, new.id);
  end if;
  return new;
end $$;

create or replace function public.cvl_refund_build_spends(p_build uuid, p_ws uuid) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  s record;
  total bigint := 0;
begin
  for s in
    select l.id, l.billing_account_id, l.workspace_id, l.amount, l.action, l.period
      from public.vendor_calls c
      join public.credit_ledger l on l.vendor_call_id = c.id and l.entry_type = 'spend'
     where c.action_id = p_build and c.workspace_id = p_ws and c.action_kind = 'plan'
       and c.vendor = 'openrouter' and c.endpoint = '/chat/completions' and c.billed_to = 'account'
       and l.workspace_id = p_ws and l.period = to_char(now() at time zone 'UTC', 'YYYY-MM')
       and not exists (select 1 from public.credit_ledger f where f.refund_of = l.id)
     order by l.seq
  loop
    perform 1 from public.billing_accounts a where a.id = s.billing_account_id for update;
    insert into public.credit_ledger
           (billing_account_id, workspace_id, entry_type, amount, action, period, balance_after, reason, refund_of)
    select s.billing_account_id, s.workspace_id, 'refund', -s.amount, s.action, s.period,
           coalesce(sum(l2.amount), 0) - s.amount, 'SEO plan not written: not charged', s.id
      from public.credit_ledger l2 where l2.billing_account_id = s.billing_account_id
    on conflict (refund_of) where refund_of is not null do nothing;
    if found then
      total := total - s.amount;
    end if;
  end loop;
  return total;
end $$;

drop function if exists public.cvl_refund_failed_plan(uuid);
create or replace function public.cvl_refund_failed_plan(p_build uuid, p_require_failed boolean default false) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  b record;
begin
  select br.id, br.workspace_id, br.suggestions_status into b
    from public.seo_briefs br where br.build_id = p_build for update;
  if not found or b.suggestions_status = 'ready'
     or (p_require_failed and b.suggestions_status is distinct from 'failed') then
    return 0;
  end if;
  update public.seo_briefs set suggestions_status = 'failed', updated_at = now()
   where id = b.id and suggestions_status is distinct from 'failed';
  return public.cvl_refund_build_spends(p_build, b.workspace_id);
end $$;

create or replace function public.cvl_refund_before_retry() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.cvl_refund_build_spends(old.build_id, old.workspace_id);
  return new;
end $$;

drop trigger if exists seo_briefs_refund_before_retry_trg on public.seo_briefs;
create trigger seo_briefs_refund_before_retry_trg before update of suggestions_status on public.seo_briefs
  for each row when (old.suggestions_status = 'failed' and new.suggestions_status = 'pending' and old.build_id is not null)
  execute function public.cvl_refund_before_retry();

create index if not exists seo_briefs_build_id_idx on public.seo_briefs (build_id) where build_id is not null;

create or replace function public.cvl_refund_failed_plans(p_limit integer default 20) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  total bigint := 0;
begin
  for r in
    select distinct br.build_id
      from public.seo_briefs br
      join public.vendor_calls c on c.action_id = br.build_id and c.workspace_id = br.workspace_id
      join public.credit_ledger l on l.vendor_call_id = c.id and l.entry_type = 'spend'
     where br.suggestions_status = 'failed' and br.build_id is not null
       and c.action_kind = 'plan' and c.billed_to = 'account'
       and l.period = to_char(now() at time zone 'UTC', 'YYYY-MM')
       and not exists (select 1 from public.credit_ledger f where f.refund_of = l.id)
     limit greatest(p_limit, 0)
  loop
    total := total + public.cvl_refund_failed_plan(r.build_id, true);
  end loop;
  return total;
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
    select l.id, l.entry_type, l.action, l.period, l.created_at, l.seq,
           (l.amount + coalesce((select sum(f.amount) from public.credit_ledger f
                                  where f.refund_of = l.id and f.entry_type = 'refund'), 0))::bigint as amount,
           l.clawback_of,
           case when l.entry_type = 'grant'
                then coalesce(l.expires_at,
                              ((l.period || '-01')::date + interval '1 month')::timestamp at time zone 'UTC')
                else l.expires_at end as eff_exp
      from public.credit_ledger l
     where l.billing_account_id = acct and l.entry_type <> 'refund'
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

do $$
declare
  fn text;
  who text;
begin
  foreach fn in array array[
    'public.cvl_post_metered_spend(uuid, bigint, text, bigint)',
    'public.cvl_refund_build_spends(uuid, uuid)',
    'public.cvl_refund_failed_plan(uuid, boolean)',
    'public.cvl_refund_before_retry()',
    'public.cvl_refund_failed_plans(integer)'
  ] loop
    execute format('revoke execute on function %s from public', fn);
    foreach who in array array['anon', 'authenticated', 'service_role', 'cvl_dashboard', 'cvl_cron', 'cvl_admin'] loop
      if exists (select 1 from pg_roles where rolname = who) then
        execute format('revoke execute on function %s from %I', fn, who);
      end if;
    end loop;
  end loop;
end $$;

comment on column public.credit_ledger.vendor_call_id is
  'The vendor_calls row a metered spend charged for (0485), stamped by vendor_calls_meter_credits. Unique.';
comment on column public.credit_ledger.refund_of is
  'The spend a refund gives back, exactly (0485). Unique: a spend is refunded at most once.';
comment on function public.cvl_refund_failed_plan(uuid, boolean) is
  'Refunds the plan-call spends of one SEO brief build that is not ready, and marks it failed, atomically (0485).';
