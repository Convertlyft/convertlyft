create table if not exists public.plan_tiers (
  plan text primary key,
  rank integer not null unique check (rank > 0)
);
insert into public.plan_tiers (plan, rank)
values ('free', 1), ('starter', 2), ('growth', 3), ('business', 4), ('agency', 5)
on conflict (plan) do nothing;

create table if not exists public.promo_codes (
  id               uuid primary key default gen_random_uuid(),
  code             text not null unique check (code ~ '^[A-Z0-9][A-Z0-9-]{2,38}[A-Z0-9]$'),
  vanity           boolean not null,
  kind             text not null check (kind in ('discount', 'credits', 'plan_trial')),
  credits          bigint check (credits is null or credits > 0),
  trial_plan       text references public.plan_tiers (plan),
  trial_days       integer check (trial_days is null or trial_days between 1 and 366),
  percent_off      integer check (percent_off is null or percent_off between 1 and 100),
  duration         text check (duration is null or duration in ('once', 'repeating', 'forever')),
  duration_months  integer check (duration_months is null or duration_months between 1 and 36),
  stripe_coupon_id text,
  max_redemptions  integer check (max_redemptions is null or max_redemptions > 0),
  redeemed_count   integer not null default 0 check (redeemed_count >= 0),
  expires_at       timestamptz,
  active           boolean not null default true,
  note             text check (note is null or length(note) <= 500),
  created_by       uuid,
  created_at       timestamptz not null default now(),
  deactivated_at   timestamptz,
  deactivated_by   uuid,
  constraint promo_codes_value_matches_kind check (
    case kind
      when 'credits' then credits is not null and trial_plan is null and trial_days is null and percent_off is null and duration is null
      when 'plan_trial' then trial_plan is not null and trial_days is not null and credits is null and percent_off is null and duration is null
      else percent_off is not null and duration is not null and credits is null and trial_plan is null and trial_days is null
        and ((duration = 'repeating') = (duration_months is not null))
    end),
  constraint promo_codes_used_within_limit check (max_redemptions is null or redeemed_count <= max_redemptions),
  constraint promo_codes_inactive_is_stamped check (active or deactivated_at is not null)
);
comment on table public.promo_codes is
  'Promo codes (0255): discount | credits | plan_trial. redeemed_count moves only by the conditional '
  'UPDATE in packages/db/src/promo.ts; once per billing account is promo_redemptions'' UNIQUE.';

create table if not exists public.promo_redemptions (
  id                 uuid primary key default gen_random_uuid(),
  promo_id           uuid not null references public.promo_codes (id),
  billing_account_id uuid not null references public.billing_accounts (id) on delete cascade,
  status             text not null check (status in ('pending', 'redeemed')),
  via                text not null check (via in ('link', 'billing', 'checkout')),
  actor_user_id      uuid,
  expires_at         timestamptz,
  stripe_session_id  text,
  ledger_entry_id    uuid,
  created_at         timestamptz not null default now(),
  redeemed_at        timestamptz,
  constraint promo_redemptions_once_per_account unique (promo_id, billing_account_id),
  constraint promo_redemptions_pending_expires check ((status = 'pending') = (expires_at is not null)),
  constraint promo_redemptions_redeemed_stamped check ((status = 'redeemed') = (redeemed_at is not null))
);
create index if not exists promo_redemptions_account_idx on public.promo_redemptions (billing_account_id);

create table if not exists public.plan_overrides (
  id                  uuid primary key default gen_random_uuid(),
  billing_account_id  uuid not null references public.billing_accounts (id) on delete cascade,
  plan                text not null references public.plan_tiers (plan),
  source              text not null check (source in ('admin', 'promo', 'sandbox')),
  label               text check (label is null or length(label) between 1 and 80),
  reason              text check (reason is null or length(reason) between 1 and 500),
  actor_user_id       uuid,
  promo_redemption_id uuid references public.promo_redemptions (id) on delete set null,
  ledger_entry_id     uuid,
  starts_at           timestamptz not null default now(),
  ends_at             timestamptz,
  closed_at           timestamptz,
  closed_by           uuid,
  close_reason        text check (close_reason is null or length(close_reason) between 1 and 500),
  created_at          timestamptz not null default now(),
  constraint plan_overrides_trial_ends check (source <> 'promo' or ends_at is not null),
  constraint plan_overrides_ends_after_start check (ends_at is null or ends_at > starts_at)
);
create unique index if not exists plan_overrides_one_open_idx
  on public.plan_overrides (billing_account_id) where closed_at is null;
create index if not exists plan_overrides_open_trials_idx
  on public.plan_overrides (ends_at) where closed_at is null and source = 'promo';

create table if not exists public.promo_attempts (
  bucket       text not null check (length(bucket) between 1 and 200),
  window_start timestamptz not null,
  hits         integer not null default 1,
  primary key (bucket, window_start)
);

alter table public.plan_tiers enable row level security;
alter table public.promo_codes enable row level security;
alter table public.promo_redemptions enable row level security;
alter table public.plan_overrides enable row level security;
alter table public.promo_attempts enable row level security;

create or replace function public.cvl_plan_rank(p text) returns integer
language sql stable security definer set search_path = '' as $$
  select t.rank from public.plan_tiers t where t.plan = p
$$;

create or replace function public.cvl_effective_plan(acct uuid, include_trial boolean default true) returns text
language sql stable security definer set search_path = '' as $$
  select case
           when o.plan is null then a.plan
           when a.plan is null then o.plan
           when public.cvl_plan_rank(o.plan) > public.cvl_plan_rank(a.plan) then o.plan
           else a.plan
         end
    from public.billing_accounts a
    left join lateral (
      select p.plan from public.plan_overrides p
       where p.billing_account_id = a.id and p.closed_at is null
         and p.starts_at <= now() and (p.ends_at is null or p.ends_at > now())
         and (include_trial or p.source <> 'promo')
       order by public.cvl_plan_rank(p.plan) desc
       limit 1) o on true
   where a.id = acct
$$;

create or replace function public.cvl_plan_override(acct uuid)
returns table (id uuid, plan text, source text, label text, ends_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select p.id, p.plan, p.source, p.label, p.ends_at from public.plan_overrides p
   where p.billing_account_id = acct and p.closed_at is null
     and p.starts_at <= now() and (p.ends_at is null or p.ends_at > now())
   order by public.cvl_plan_rank(p.plan) desc
   limit 1
$$;

create or replace function public.cvl_spend_block(ws uuid, platform_cap_usd numeric default null) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when public.cvl_platform_day_spend() >= coalesce(platform_cap_usd, 20) then 'platform'
    when exists (select 1 from public.workspaces w
                  where w.id = ws and public.cvl_effective_plan(w.billing_account_id) is not null)
         and public.cvl_account_balance(ws) <= 0 then 'credits'
  end
$$;

do $$
declare
  fn text;
  t text;
begin
  foreach t in array array['plan_tiers', 'promo_codes', 'promo_redemptions', 'plan_overrides', 'promo_attempts'] loop
    execute format('revoke all on table public.%I from public', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on table public.%I from anon, authenticated', t);
    end if;
    if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
      execute format('revoke all on table public.%I from cvl_local_ro', t);
    end if;
  end loop;

  foreach fn in array array[
    'public.cvl_plan_rank(text)',
    'public.cvl_effective_plan(uuid, boolean)',
    'public.cvl_plan_override(uuid)',
    'public.cvl_spend_block(uuid, numeric)'
  ] loop
    execute format('revoke execute on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke execute on function %s from anon, authenticated', fn);
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.promo_codes, public.promo_redemptions,
      public.plan_overrides, public.promo_attempts to cvl_dashboard;
    grant select on table public.plan_tiers to cvl_dashboard;
    grant execute on function public.cvl_plan_rank(text) to cvl_dashboard;
    grant execute on function public.cvl_effective_plan(uuid, boolean) to cvl_dashboard;
    grant execute on function public.cvl_plan_override(uuid) to cvl_dashboard;
    grant execute on function public.cvl_spend_block(uuid, numeric) to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant execute on function public.cvl_effective_plan(uuid, boolean) to cvl_local_ro;
    grant execute on function public.cvl_plan_override(uuid) to cvl_local_ro;
    grant execute on function public.cvl_spend_block(uuid, numeric) to cvl_local_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant select on table public.plan_tiers to cvl_admin;
    grant select, insert on table public.promo_codes to cvl_admin;
    grant update (active, deactivated_at, deactivated_by) on table public.promo_codes to cvl_admin;
    grant select on table public.promo_redemptions to cvl_admin;
    grant select, insert on table public.plan_overrides to cvl_admin;
    grant update (closed_at, closed_by, close_reason) on table public.plan_overrides to cvl_admin;
    grant select (id, plan, stripe_customer_id, stripe_subscription_id, plan_interval) on table public.billing_accounts to cvl_admin;
    grant select (billing_account_id) on table public.workspaces to cvl_admin;
    grant execute on function public.cvl_plan_rank(text) to cvl_admin;
    grant execute on function public.cvl_effective_plan(uuid, boolean) to cvl_admin;
    grant execute on function public.cvl_plan_override(uuid) to cvl_admin;
  end if;
end $$;

create or replace function public.cvl_sandbox_plan_to_override(acct uuid, actor uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  a record;
  made uuid;
begin
  select id, plan, stripe_subscription_id into a from public.billing_accounts where id = acct for update;
  if a.id is null then raise exception 'no billing account %', acct; end if;
  if a.stripe_subscription_id is not null then raise exception 'account % has a subscription on file', acct; end if;
  if a.plan is null or a.plan = 'free' then raise exception 'account % is not on a paid tier', acct; end if;
  if exists (select 1 from public.plan_overrides where billing_account_id = acct and closed_at is null) then
    raise exception 'account % already has an open override', acct;
  end if;
  insert into public.plan_overrides (billing_account_id, plan, source, label, reason, actor_user_id)
  values (acct, a.plan, 'sandbox', 'sandbox test checkout',
          'Tier set by a sandbox test checkout with no subscription behind it (admin A3).', actor)
  returning id into made;
  update public.billing_accounts set plan = 'free', plan_interval = null where id = acct;
  return made;
end $$;
revoke execute on function public.cvl_sandbox_plan_to_override(uuid, uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.cvl_sandbox_plan_to_override(uuid, uuid) from anon, authenticated;
  end if;
end $$;

comment on function public.cvl_effective_plan(uuid, boolean) is
  'THE tier an account is on (0255): the higher of billing_accounts.plan (paid, webhook-written) and the '
  'best live plan_overrides row. include_trial=false leaves plan trials out (the monthly refill).';
