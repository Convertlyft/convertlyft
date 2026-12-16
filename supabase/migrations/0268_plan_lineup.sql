do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'billing_accounts_plan_fkey') then
    alter table billing_accounts drop constraint if exists billing_accounts_plan_check;
    alter table billing_accounts add constraint billing_accounts_plan_check
      check (plan is null or plan in ('free', 'pro', 'scale', 'starter', 'growth', 'business', 'agency'));
  end if;
end $$;

alter table billing_accounts add column if not exists plan_visits integer
  check (plan_visits is null or plan_visits > 0);
comment on column billing_accounts.plan_visits is
  'The Scale step bought, as visits a month (0268). NULL = the base step, or not on Scale. '
  'Price, credits and pages for the step come from plans.ts SCALE_STEPS.';
alter table billing_accounts drop constraint if exists billing_accounts_plan_visits_scale_check;
alter table billing_accounts add constraint billing_accounts_plan_visits_scale_check
  check (plan_visits is null or plan = 'scale');
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant select (plan_visits) on table billing_accounts to cvl_local_ro;
    grant select (workspace_id, status, finished_at, pages_crawled, max_pages) on table crawl_jobs to cvl_local_ro;
    grant select (workspace_id, started_at) on table replay_recordings to cvl_local_ro;
  end if;
end $$;

create table if not exists account_usage_fit (
  account_id   uuid primary key references billing_accounts (id) on delete cascade,
  from_day     date not null,
  to_day       date not null,
  visits       integer not null check (visits >= 0),
  pages        integer not null check (pages >= 0),
  credits      bigint not null check (credits >= 0),
  computed_at  timestamptz not null default now()
);
comment on table account_usage_fit is
  'The last 30 days of visits, pages and credits per billing account (0268), counted at most hourly '
  'for the plan page''s "fits your usage"; replaced on refresh.';
alter table account_usage_fit enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table account_usage_fit from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table account_usage_fit to cvl_dashboard;
  end if;
end $$;

do $$
begin
  if to_regclass('public.plan_tiers') is not null then
    update plan_tiers set rank = rank + 1000;
    insert into plan_tiers (plan, rank) values ('pro', 2003), ('scale', 2006)
      on conflict (plan) do nothing;
    update plan_tiers t set rank = v.r
      from (values ('free', 1), ('starter', 2), ('pro', 3), ('growth', 4), ('business', 5), ('scale', 6), ('agency', 7)) as v(p, r)
     where t.plan = v.p;
  end if;
end $$;
