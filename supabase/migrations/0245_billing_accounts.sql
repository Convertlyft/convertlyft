create table if not exists billing_accounts (
  id                            uuid primary key default gen_random_uuid(),
  owner_user_id                 uuid unique,
  plan                          text check (plan is null or plan in ('free', 'starter', 'growth', 'business', 'agency')),
  plan_interval                 text check (plan_interval in ('month', 'year')),
  plan_changed_at               timestamptz,
  stripe_customer_id            text,
  stripe_subscription_id        text,
  credit_topup_monthly_cap_usd  numeric(10, 2) check (credit_topup_monthly_cap_usd is null or credit_topup_monthly_cap_usd > 0),
  created_at                    timestamptz not null default now()
);
comment on table billing_accounts is
  'Who pays (0245). Plan, Stripe customer and the one credit pool belong here; every workspace '
  '(site) points at one. NULL plan = nobody has said, exactly as 0131 had it on workspaces.';

alter table billing_accounts enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table billing_accounts from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    revoke all on table billing_accounts from cvl_local_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table billing_accounts to cvl_dashboard;
  end if;
end $$;

alter table workspaces add column if not exists billing_account_id uuid references billing_accounts (id);
create index if not exists workspaces_billing_account_idx on workspaces (billing_account_id);

do $$
declare
  r record;
  acct uuid;
begin
  for r in
    select distinct on (o.user_id) o.user_id
      from workspace_members o
     where o.role = 'owner' and o.removed_at is null
       and exists (select 1 from workspaces w where w.id = o.workspace_id and w.billing_account_id is null)
     order by o.user_id
  loop
    insert into billing_accounts (owner_user_id, plan, plan_interval, plan_changed_at,
                                  stripe_customer_id, stripe_subscription_id, credit_topup_monthly_cap_usd)
    select r.user_id, best.plan, best.plan_interval, best.plan_changed_at,
           best.stripe_customer_id, best.stripe_subscription_id, best.credit_topup_monthly_cap_usd
      from (select w.*
              from workspaces w
              join workspace_members m on m.workspace_id = w.id and m.user_id = r.user_id
                                      and m.role = 'owner' and m.removed_at is null
             order by array_position(array['agency', 'business', 'growth', 'starter', 'free'], w.plan) nulls last,
                      (w.stripe_customer_id is null), w.created_at
             limit 1) best
    returning id into acct;

    update workspaces w set billing_account_id = acct
     where w.billing_account_id is null
       and exists (select 1 from workspace_members m
                    where m.workspace_id = w.id and m.user_id = r.user_id
                      and m.role = 'owner' and m.removed_at is null
                      and m.created_at = (select min(m2.created_at) from workspace_members m2
                                           where m2.workspace_id = w.id and m2.role = 'owner'
                                             and m2.removed_at is null));
  end loop;

  for r in select id, plan, plan_interval, plan_changed_at, stripe_customer_id, stripe_subscription_id,
                  credit_topup_monthly_cap_usd
             from workspaces where billing_account_id is null
  loop
    insert into billing_accounts (plan, plan_interval, plan_changed_at, stripe_customer_id,
                                  stripe_subscription_id, credit_topup_monthly_cap_usd)
    values (r.plan, r.plan_interval, r.plan_changed_at, r.stripe_customer_id,
            r.stripe_subscription_id, r.credit_topup_monthly_cap_usd)
    returning id into acct;
    update workspaces set billing_account_id = acct where id = r.id;
  end loop;
end $$;

create or replace function workspaces_default_billing_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.billing_account_id is null then
    insert into public.billing_accounts default values returning id into new.billing_account_id;
  end if;
  return new;
end $$;
do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'workspaces_default_billing_account_trg' and not tgisinternal) then
    create trigger workspaces_default_billing_account_trg
      before insert on workspaces for each row execute function workspaces_default_billing_account();
  end if;
end $$;
alter table workspaces alter column billing_account_id set not null;

alter table credit_ledger add column if not exists billing_account_id uuid references billing_accounts (id) on delete cascade;
alter table credit_ledger alter column workspace_id drop not null;

alter table credit_ledger disable trigger credit_ledger_append_only_trg;
update credit_ledger l set billing_account_id = w.billing_account_id
  from workspaces w where w.id = l.workspace_id and l.billing_account_id is null;
alter table credit_ledger enable trigger credit_ledger_append_only_trg;
alter table credit_ledger alter column billing_account_id set not null;

alter table credit_ledger drop constraint if exists credit_ledger_workspace_id_fkey;
alter table credit_ledger add constraint credit_ledger_workspace_id_fkey
  foreign key (workspace_id) references workspaces (id) on delete set null;

create or replace function credit_ledger_default_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.billing_account_id is null and new.workspace_id is not null then
    select w.billing_account_id into new.billing_account_id from public.workspaces w where w.id = new.workspace_id;
  end if;
  return new;
end $$;
do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'credit_ledger_default_account_trg' and not tgisinternal) then
    create trigger credit_ledger_default_account_trg
      before insert on credit_ledger for each row execute function credit_ledger_default_account();
  end if;
end $$;

create or replace function credit_ledger_append_only() returns trigger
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
          new.period, new.balance_after, new.created_at)
         is not distinct from
         (old.id, old.billing_account_id, old.entry_type, old.amount, old.action, old.actor_user_id,
          old.period, old.balance_after, old.created_at) then
    return new;
  end if;
  raise exception 'credit_ledger is append-only: a posted receipt cannot be changed'
    using errcode = 'restrict_violation';
end $$;

create index if not exists credit_ledger_account_recent_idx
  on credit_ledger (billing_account_id, created_at desc, id desc);
create index if not exists credit_ledger_account_period_idx
  on credit_ledger (billing_account_id, period);
create unique index if not exists credit_ledger_one_account_grant_per_period_idx
  on credit_ledger (billing_account_id, period) where entry_type = 'grant' and workspace_id is null;

create or replace function cvl_credits_for_usd(usd numeric) returns bigint
language sql immutable set search_path = '' as $$
  select case when usd is null or usd <= 0 then 0::bigint else ceil(usd * 3000)::bigint end
$$;

create or replace function cvl_post_metered_spend(ws uuid, credits bigint, what text) returns void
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
         (billing_account_id, workspace_id, entry_type, amount, action, actor_user_id, period, balance_after)
  select acct, ws, 'spend', -credits, left(what, 64), null,
         to_char(now() at time zone 'UTC', 'YYYY-MM'), coalesce(sum(l.amount), 0) - credits
    from public.credit_ledger l where l.billing_account_id = acct;
end $$;

create or replace function cvl_meter_operator_run() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.cvl_post_metered_spend(
    new.workspace_id,
    public.cvl_credits_for_usd(coalesce(new.cost_usd, 0) - coalesce(case when tg_op = 'UPDATE' then old.cost_usd end, 0)),
    'run:' || new.run_type);
  return null;
end $$;

create or replace function cvl_meter_cost_row() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.cvl_post_metered_spend(
    new.workspace_id,
    public.cvl_credits_for_usd(coalesce(new.cost_usd, 0) - coalesce(case when tg_op = 'UPDATE' then old.cost_usd end, 0)),
    tg_argv[0]);
  return null;
end $$;

create or replace function cvl_meter_error_fix() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  now_usd numeric := case when jsonb_typeof(new.detail -> 'cost_usd') = 'number' then (new.detail ->> 'cost_usd')::numeric else 0 end;
  was_usd numeric := 0;
begin
  if coalesce(new.detail ->> 'source', '') <> 'error_fix' then
    return null;
  end if;
  if tg_op = 'UPDATE' and jsonb_typeof(old.detail -> 'cost_usd') = 'number' then
    was_usd := (old.detail ->> 'cost_usd')::numeric;
  end if;
  perform public.cvl_post_metered_spend(new.workspace_id, public.cvl_credits_for_usd(now_usd - was_usd), 'error-fix-draft');
  return null;
end $$;

create or replace function cvl_meter_audit_pages() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  pages bigint;
begin
  if new.provider is distinct from 'spider' or new.source is distinct from 'app'
     or new.status <> 'done' or old.status = 'done' then
    return null;
  end if;
  pages := least(
    coalesce((new.summary ->> 'rows')::bigint, 0),
    coalesce((new.summary -> 'run' -> 'config' ->> 'maxPages')::bigint, (new.summary ->> 'rows')::bigint, 0));
  perform public.cvl_post_metered_spend(new.workspace_id, pages, 'crawl-pages');
  return null;
end $$;

create or replace function cvl_meter_crawl_job_pages() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status not in ('done', 'failed', 'cancelled') or old.status = new.status then
    return null;
  end if;
  perform public.cvl_post_metered_spend(new.workspace_id, least(coalesce(new.pages_crawled, 0), new.max_pages)::bigint, 'crawl-pages');
  return null;
end $$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'operator_runs_meter_credits_trg' and not tgisinternal) then
    create trigger operator_runs_meter_credits_trg after insert or update of cost_usd on operator_runs
      for each row execute function cvl_meter_operator_run();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'ask_turns_meter_credits_trg' and not tgisinternal) then
    create trigger ask_turns_meter_credits_trg after insert or update of cost_usd on ask_turns
      for each row execute function cvl_meter_cost_row('ask');
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'content_drafts_meter_credits_trg' and not tgisinternal) then
    create trigger content_drafts_meter_credits_trg after insert or update of cost_usd on content_drafts
      for each row execute function cvl_meter_cost_row('content-draft');
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'proposals_meter_error_fix_trg' and not tgisinternal) then
    create trigger proposals_meter_error_fix_trg after insert or update of detail on proposals
      for each row execute function cvl_meter_error_fix();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'seo_audit_runs_meter_pages_trg' and not tgisinternal) then
    create trigger seo_audit_runs_meter_pages_trg after update of status on seo_audit_runs
      for each row execute function cvl_meter_audit_pages();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'crawl_jobs_meter_pages_trg' and not tgisinternal) then
    create trigger crawl_jobs_meter_pages_trg after update of status on crawl_jobs
      for each row execute function cvl_meter_crawl_job_pages();
  end if;
end $$;

create or replace function cvl_account_balance(ws uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(l.amount), 0)::bigint
    from public.credit_ledger l
    join public.workspaces w on w.billing_account_id = l.billing_account_id
   where w.id = ws
$$;

create or replace function cvl_platform_day_spend() returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce((select sum(cost_usd) from public.operator_runs where run_date = (now() at time zone 'UTC')::date), 0)
       + coalesce((select sum(cost_usd) from public.ask_turns where created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'), 0)
       + coalesce((select sum(cost_usd) from public.content_drafts where created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'), 0)
       + coalesce((select sum((detail ->> 'cost_usd')::numeric) from public.proposals
                    where detail ->> 'source' = 'error_fix' and jsonb_typeof(detail -> 'cost_usd') = 'number'
                      and created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'), 0)
$$;

create or replace function cvl_spend_block(ws uuid, platform_cap_usd numeric default null) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when public.cvl_platform_day_spend() >= coalesce(platform_cap_usd, 20) then 'platform'
    when exists (select 1 from public.workspaces w join public.billing_accounts a on a.id = w.billing_account_id
                  where w.id = ws and a.plan is not null)
         and public.cvl_account_balance(ws) <= 0 then 'credits'
  end
$$;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.workspaces_default_billing_account()',
    'public.credit_ledger_default_account()',
    'public.cvl_post_metered_spend(uuid, bigint, text)',
    'public.cvl_meter_operator_run()',
    'public.cvl_meter_cost_row()',
    'public.cvl_meter_error_fix()',
    'public.cvl_meter_audit_pages()',
    'public.cvl_meter_crawl_job_pages()',
    'public.cvl_account_balance(uuid)',
    'public.cvl_platform_day_spend()',
    'public.cvl_spend_block(uuid, numeric)'
  ] loop
    execute format('revoke execute on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke execute on function %s from anon, authenticated', fn);
    end if;
  end loop;
  foreach fn in array array['public.cvl_spend_block(uuid, numeric)', 'public.cvl_account_balance(uuid)'] loop
    if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
      execute format('grant execute on function %s to cvl_dashboard', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
      execute format('grant execute on function %s to cvl_local_ro', fn);
    end if;
  end loop;
end $$;
