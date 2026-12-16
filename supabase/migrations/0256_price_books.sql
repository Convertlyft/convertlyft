do $$
begin
  update public.plan_tiers set rank = rank + 1000;
  insert into public.plan_tiers (plan, rank) values ('pro', 2003), ('scale', 2006) on conflict (plan) do nothing;
  update public.plan_tiers t set rank = v.r
    from (values ('free', 1), ('starter', 2), ('pro', 3), ('growth', 4), ('business', 5), ('scale', 6), ('agency', 7)) as v(p, r)
   where t.plan = v.p;
end $$;

alter table public.billing_accounts drop constraint if exists billing_accounts_plan_check;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'billing_accounts_plan_fkey'
                  and conrelid = 'public.billing_accounts'::regclass) then
    alter table public.billing_accounts add constraint billing_accounts_plan_fkey
      foreign key (plan) references public.plan_tiers (plan);
  end if;
end $$;

create table if not exists public.price_book_versions (
  version            integer primary key check (version > 0),
  label              text not null check (length(label) between 1 and 80),
  status             text not null default 'draft' check (status in ('draft', 'published')),
  based_on           integer references public.price_book_versions (version),
  credit_multiplier  integer not null check (credit_multiplier > 0),
  pack_credits       integer not null check (pack_credits > 0),
  pack_usd           numeric(10, 2) not null check (pack_usd > 0),
  field_modes        jsonb not null,
  source             text not null check (source in ('plans.ts', 'admin')),
  grandfather        boolean,
  tier_map           jsonb,
  notice_days        integer check (notice_days is null or notice_days > 0),
  effective_at       timestamptz,
  published_at       timestamptz,
  published_by       uuid,
  created_at         timestamptz not null default now(),
  created_by         uuid,
  check ((status = 'published') = (published_at is not null and effective_at is not null and grandfather is not null))
);
comment on table public.price_book_versions is
  'Price book versions (0256, admin A4). Drafts until published from the admin Pricing tab; a published '
  'version is immutable. v1 = the plans.ts lineup, seeded by cvl_price_book_seed.';

create table if not exists public.price_book_plans (
  version                 integer not null references public.price_book_versions (version) on delete cascade,
  plan                    text not null references public.plan_tiers (plan),
  step_visits             integer not null default 0 check (step_visits >= 0),
  legacy                  boolean not null,
  price_usd_monthly       numeric(10, 2) not null check (price_usd_monthly >= 0),
  price_usd_yearly        numeric(10, 2) not null check (price_usd_yearly >= 0),
  credits_per_month       integer not null check (credits_per_month >= 0),
  visits_per_month        integer check (visits_per_month is null or visits_per_month > 0),
  pages_per_month         integer check (pages_per_month is null or pages_per_month > 0),
  event_retention_months  integer not null check (event_retention_months > 0),
  primary key (version, plan, step_visits),
  check ((plan = 'scale') = (step_visits > 0))
);

create table if not exists public.price_book_settings (
  id           boolean primary key default true check (id),
  notice_days  integer check (notice_days is null or notice_days > 0),
  set_at       timestamptz,
  set_by       uuid
);
insert into public.price_book_settings (id) values (true) on conflict (id) do nothing;

alter table public.billing_accounts add column if not exists price_book_version integer
  references public.price_book_versions (version);
comment on column public.billing_accounts.price_book_version is
  'The price book version the account is priced at (0256). Set at creation to the current published version; '
  'moved by a completed Checkout or, for a subscriber, when the Stripe schedule phase starts (webhook).';

create table if not exists public.price_book_moves (
  id                      uuid primary key default gen_random_uuid(),
  billing_account_id      uuid not null references public.billing_accounts (id) on delete cascade,
  kind                    text not null check (kind in ('publish', 'downgrade')),
  from_version            integer not null references public.price_book_versions (version),
  to_version              integer not null references public.price_book_versions (version),
  from_plan               text references public.plan_tiers (plan),
  to_plan                 text references public.plan_tiers (plan),
  to_visits               integer,
  to_interval             text check (to_interval is null or to_interval in ('month', 'year')),
  effective_at            timestamptz not null,
  stripe_subscription_id  text check (length(stripe_subscription_id) <= 255),
  stripe_schedule_id      text check (length(stripe_schedule_id) <= 255),
  status                  text not null default 'pending' check (status in ('pending', 'applied', 'released', 'failed')),
  detail                  text check (length(detail) <= 500),
  created_at              timestamptz not null default now(),
  applied_at              timestamptz
);
create unique index if not exists price_book_moves_one_pending_idx
  on public.price_book_moves (billing_account_id) where status = 'pending';
create index if not exists price_book_moves_subscription_idx
  on public.price_book_moves (stripe_subscription_id) where stripe_subscription_id is not null;

create table if not exists public.price_book_notices (
  id                  uuid primary key default gen_random_uuid(),
  move_id             uuid not null references public.price_book_moves (id) on delete cascade,
  billing_account_id  uuid not null references public.billing_accounts (id) on delete cascade,
  kind                text not null check (kind in ('publish', 'reminder')),
  due_at              timestamptz not null,
  status              text not null default 'held' check (status in ('held', 'sent', 'failed', 'skipped')),
  email_log_resend_id text,
  sent_at             timestamptz,
  detail              text check (length(detail) <= 500),
  unique (move_id, kind)
);

alter table public.price_book_versions enable row level security;
alter table public.price_book_plans enable row level security;
alter table public.price_book_settings enable row level security;
alter table public.price_book_moves enable row level security;
alter table public.price_book_notices enable row level security;

create or replace function public.price_book_published_immutable() returns trigger
language plpgsql set search_path = '' as $$
declare
  v integer := case when tg_op = 'INSERT' then new.version else old.version end;
begin
  if tg_table_name = 'price_book_versions' then
    if tg_op = 'UPDATE' and old.status = 'draft' then return new; end if;
    if tg_op = 'DELETE' and old.status = 'draft' then return old; end if;
  elsif not exists (select 1 from public.price_book_versions p where p.version = v and p.status = 'published') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  raise exception 'price book version % is published: publish a new version instead', v
    using errcode = 'restrict_violation';
end $$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'price_book_versions_immutable_trg' and not tgisinternal) then
    create trigger price_book_versions_immutable_trg before update or delete on public.price_book_versions
      for each row execute function public.price_book_published_immutable();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'price_book_plans_immutable_trg' and not tgisinternal) then
    create trigger price_book_plans_immutable_trg before insert or update or delete on public.price_book_plans
      for each row execute function public.price_book_published_immutable();
  end if;
end $$;

create or replace function public.cvl_price_book_seed(payload jsonb) returns text
language plpgsql set search_path = '' as $$
declare
  v integer := (payload ->> 'version')::integer;
  want jsonb;
  have jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
           'plan', r.plan, 'step_visits', coalesce(r.step_visits, 0), 'legacy', r.legacy,
           'price_usd_monthly', r.price_usd_monthly, 'price_usd_yearly', r.price_usd_yearly,
           'credits_per_month', r.credits_per_month, 'visits_per_month', r.visits_per_month,
           'pages_per_month', r.pages_per_month, 'event_retention_months', r.event_retention_months)
           order by r.plan, coalesce(r.step_visits, 0)), '[]'::jsonb)
    into want
    from jsonb_to_recordset(payload -> 'plans') as r(plan text, step_visits integer, legacy boolean,
         price_usd_monthly numeric, price_usd_yearly numeric, credits_per_month integer,
         visits_per_month integer, pages_per_month integer, event_retention_months integer);

  if exists (select 1 from public.price_book_versions where version = v) then
    select coalesce(jsonb_agg(jsonb_build_object(
             'plan', p.plan, 'step_visits', p.step_visits, 'legacy', p.legacy,
             'price_usd_monthly', p.price_usd_monthly, 'price_usd_yearly', p.price_usd_yearly,
             'credits_per_month', p.credits_per_month, 'visits_per_month', p.visits_per_month,
             'pages_per_month', p.pages_per_month, 'event_retention_months', p.event_retention_months)
             order by p.plan, p.step_visits), '[]'::jsonb)
      into have from public.price_book_plans p where p.version = v;
    if have = want and exists (select 1 from public.price_book_versions x where x.version = v
         and x.credit_multiplier = (payload ->> 'credit_multiplier')::integer
         and x.pack_credits = (payload ->> 'pack_credits')::integer
         and x.pack_usd = (payload ->> 'pack_usd')::numeric
         and x.field_modes = payload -> 'field_modes') then
      return 'unchanged';
    end if;
    raise exception 'price book version % differs from the seed: publish a new version instead', v;
  end if;

  insert into public.price_book_versions (version, label, status, credit_multiplier, pack_credits, pack_usd, field_modes, source)
  values (v, payload ->> 'label', 'draft', (payload ->> 'credit_multiplier')::integer,
          (payload ->> 'pack_credits')::integer, (payload ->> 'pack_usd')::numeric, payload -> 'field_modes', 'plans.ts');
  insert into public.price_book_plans (version, plan, step_visits, legacy, price_usd_monthly, price_usd_yearly,
                                       credits_per_month, visits_per_month, pages_per_month, event_retention_months)
  select v, r.plan, coalesce(r.step_visits, 0), r.legacy, r.price_usd_monthly, r.price_usd_yearly,
         r.credits_per_month, r.visits_per_month, r.pages_per_month, r.event_retention_months
    from jsonb_to_recordset(payload -> 'plans') as r(plan text, step_visits integer, legacy boolean,
         price_usd_monthly numeric, price_usd_yearly numeric, credits_per_month integer,
         visits_per_month integer, pages_per_month integer, event_retention_months integer);
  update public.price_book_versions
     set status = 'published', effective_at = now(), published_at = now(), grandfather = true
   where version = v;
  return 'inserted';
end $$;

select public.cvl_price_book_seed($seed${"version":1,"label":"v1 — the plans.ts lineup","credit_multiplier":3000,"pack_credits":5000,"pack_usd":10,"field_modes":{"price_usd_monthly":"enforced","price_usd_yearly":"enforced","credit_multiplier":"enforced","pack_usd":"enforced","credits_per_month":"display","visits_per_month":"display","pages_per_month":"display","event_retention_months":"display","legacy":"display","pack_credits":"display"},"plans":[{"plan":"free","step_visits":0,"legacy":false,"price_usd_monthly":0,"price_usd_yearly":0,"credits_per_month":5000,"visits_per_month":3000,"pages_per_month":50,"event_retention_months":24},{"plan":"starter","step_visits":0,"legacy":true,"price_usd_monthly":19,"price_usd_yearly":190,"credits_per_month":15000,"visits_per_month":null,"pages_per_month":null,"event_retention_months":1},{"plan":"pro","step_visits":0,"legacy":false,"price_usd_monthly":39,"price_usd_yearly":390,"credits_per_month":12000,"visits_per_month":6000,"pages_per_month":2000,"event_retention_months":24},{"plan":"growth","step_visits":0,"legacy":true,"price_usd_monthly":49,"price_usd_yearly":490,"credits_per_month":50000,"visits_per_month":null,"pages_per_month":null,"event_retention_months":6},{"plan":"business","step_visits":0,"legacy":true,"price_usd_monthly":99,"price_usd_yearly":990,"credits_per_month":150000,"visits_per_month":null,"pages_per_month":null,"event_retention_months":12},{"plan":"scale","step_visits":25000,"legacy":false,"price_usd_monthly":129,"price_usd_yearly":1290,"credits_per_month":40000,"visits_per_month":25000,"pages_per_month":20000,"event_retention_months":24},{"plan":"scale","step_visits":50000,"legacy":false,"price_usd_monthly":199,"price_usd_yearly":1990,"credits_per_month":60000,"visits_per_month":50000,"pages_per_month":30000,"event_retention_months":24},{"plan":"scale","step_visits":100000,"legacy":false,"price_usd_monthly":329,"price_usd_yearly":3290,"credits_per_month":80000,"visits_per_month":100000,"pages_per_month":40000,"event_retention_months":24},{"plan":"scale","step_visits":250000,"legacy":false,"price_usd_monthly":699,"price_usd_yearly":6990,"credits_per_month":120000,"visits_per_month":250000,"pages_per_month":60000,"event_retention_months":24},{"plan":"scale","step_visits":500000,"legacy":false,"price_usd_monthly":1199,"price_usd_yearly":11990,"credits_per_month":160000,"visits_per_month":500000,"pages_per_month":80000,"event_retention_months":24},{"plan":"scale","step_visits":1000000,"legacy":false,"price_usd_monthly":2199,"price_usd_yearly":21990,"credits_per_month":200000,"visits_per_month":1000000,"pages_per_month":100000,"event_retention_months":24},{"plan":"agency","step_visits":0,"legacy":true,"price_usd_monthly":199,"price_usd_yearly":1990,"credits_per_month":500000,"visits_per_month":null,"pages_per_month":null,"event_retention_months":24}]}$seed$::jsonb);

update public.billing_accounts set price_book_version = 1 where price_book_version is null;

create or replace function public.cvl_current_price_version() returns integer
language sql stable security definer set search_path = '' as $$
  select max(v.version) from public.price_book_versions v where v.status = 'published' and v.effective_at <= now()
$$;

create or replace function public.cvl_account_price_version(acct uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select m.to_version from public.price_book_moves m
      where m.billing_account_id = acct and m.status = 'pending' and m.kind = 'publish'
        and m.stripe_subscription_id is null and m.effective_at <= now()
      order by m.effective_at desc limit 1),
    (select a.price_book_version from public.billing_accounts a where a.id = acct),
    public.cvl_current_price_version())
$$;

create or replace function public.price_book_pin_new_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.price_book_version is null then
    new.price_book_version := public.cvl_current_price_version();
  end if;
  return new;
end $$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'billing_accounts_pin_price_book_trg' and not tgisinternal) then
    create trigger billing_accounts_pin_price_book_trg before insert on public.billing_accounts
      for each row execute function public.price_book_pin_new_account();
  end if;
end $$;

create or replace function public.cvl_apply_due_price_moves() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
begin
  with due as (
    update public.price_book_moves m set status = 'applied', applied_at = now()
     where m.status = 'pending' and m.kind = 'publish' and m.stripe_subscription_id is null and m.effective_at <= now()
    returning m.billing_account_id, m.to_version
  )
  update public.billing_accounts a set price_book_version = d.to_version from due d where a.id = d.billing_account_id;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.cvl_credits_for_usd(usd numeric, acct uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select case when usd is null or usd <= 0 then 0::bigint
    else ceil(usd * coalesce(
      (select v.credit_multiplier from public.price_book_versions v where v.version = public.cvl_account_price_version(acct)),
      public.cvl_credits_for_usd(1::numeric)))::bigint end
$$;

do $$
begin
  if to_regclass('public.vendor_calls') is not null then
    execute $fn$
create or replace function public.vendor_calls_meter_credits() returns trigger
language plpgsql security definer set search_path = '' as $body$
begin
  if new.account_id is null and new.workspace_id is not null then
    select w.billing_account_id into new.account_id from public.workspaces w where w.id = new.workspace_id;
  end if;
  if new.workspace_id is not null and new.cost_usd is not null and new.cost_usd > 0 then
    perform public.cvl_post_metered_spend(new.workspace_id, public.cvl_credits_for_usd(new.cost_usd, new.account_id), new.feature);
  end if;
  return new;
end $body$
$fn$;
  end if;
end $$;

create or replace function public.cvl_events_retention_months() returns integer
language plpgsql stable security definer set search_path = '' as $$
declare
  r text;
  iv interval;
begin
  if to_regclass('partman.part_config') is null then
    return null;
  end if;
  execute 'select retention from partman.part_config where parent_table = $1' into r using 'public.events_v2';
  if r is null then
    return null;
  end if;
  iv := r::interval;
  return (extract(year from iv) * 12 + extract(month from iv))::integer;
exception when others then
  return null;
end $$;

create or replace function public.cvl_price_book_accounts()
returns table (id uuid, plan text, plan_interval text, plan_visits integer, stripe_subscription_id text,
               price_version integer, owner_user_id uuid, owner_email text,
               live_monthly_cents bigint, live_payments bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  return query execute $q$
    select a.id, a.plan, a.plan_interval, a.plan_visits, a.stripe_subscription_id,
           public.cvl_account_price_version(a.id), a.owner_user_id, u.email::text,
           (select case when p.plan_interval = 'year' then round(p.total_cents / 12.0)::bigint else p.total_cents end
              from public.payments p
             where p.billing_account_id = a.id and p.kind = 'plan' and p.livemode
             order by p.paid_at desc limit 1),
           (select count(*) from public.payments p where p.billing_account_id = a.id and p.livemode)
      from public.billing_accounts a
      left join auth.users u on u.id = a.owner_user_id
     order by a.created_at, a.id
  $q$;
end $$;

create or replace function public.cvl_price_move_scheduled(move uuid, schedule text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.price_book_moves set stripe_schedule_id = schedule where id = move;
  execute 'update public.billing_accounts a set stripe_schedule_id = $2
             from public.price_book_moves m where m.id = $1 and a.id = m.billing_account_id'
    using move, schedule;
end $$;

do $$
declare
  t text;
  fn text;
begin
  foreach t in array array['price_book_versions', 'price_book_plans', 'price_book_settings', 'price_book_moves', 'price_book_notices'] loop
    execute format('revoke all on table public.%I from public', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on table public.%I from anon, authenticated', t);
    end if;
    if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
      execute format('revoke all on table public.%I from cvl_local_ro', t);
    end if;
  end loop;

  foreach fn in array array[
    'public.price_book_published_immutable()',
    'public.cvl_price_book_seed(jsonb)',
    'public.cvl_current_price_version()',
    'public.cvl_account_price_version(uuid)',
    'public.price_book_pin_new_account()',
    'public.cvl_apply_due_price_moves()',
    'public.cvl_credits_for_usd(numeric, uuid)',
    'public.cvl_events_retention_months()',
    'public.cvl_price_book_accounts()',
    'public.cvl_price_move_scheduled(uuid, text)'
  ] loop
    execute format('revoke execute on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke execute on function %s from anon, authenticated', fn);
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select on table public.price_book_versions, public.price_book_plans to cvl_dashboard;
    grant select, insert, update, delete on table public.price_book_moves to cvl_dashboard;
    grant execute on function public.cvl_account_price_version(uuid) to cvl_dashboard;
    grant execute on function public.cvl_current_price_version() to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant select, insert, update, delete on table public.price_book_versions, public.price_book_plans to cvl_admin;
    grant select, update on table public.price_book_settings to cvl_admin;
    grant select, insert, update on table public.price_book_moves, public.price_book_notices to cvl_admin;
    grant execute on function public.cvl_price_book_accounts() to cvl_admin;
    grant execute on function public.cvl_price_move_scheduled(uuid, text) to cvl_admin;
    grant execute on function public.cvl_account_price_version(uuid) to cvl_admin;
    grant execute on function public.cvl_current_price_version() to cvl_admin;
    grant execute on function public.cvl_apply_due_price_moves() to cvl_admin;
    grant execute on function public.cvl_events_retention_months() to cvl_admin;
  end if;
end $$;
