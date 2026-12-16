
alter table billing_accounts add column if not exists suspended_at timestamptz;
alter table billing_accounts add column if not exists suspend_kind text;
alter table billing_accounts add column if not exists suspend_reason text;
alter table billing_accounts add column if not exists suspended_by uuid;

alter table billing_accounts drop constraint if exists billing_accounts_suspend_kind_check;
alter table billing_accounts add constraint billing_accounts_suspend_kind_check
  check (suspend_kind is null or suspend_kind in ('soft', 'lock'));
alter table billing_accounts drop constraint if exists billing_accounts_suspend_pair;
alter table billing_accounts add constraint billing_accounts_suspend_pair
  check ((suspended_at is null) = (suspend_kind is null)
         and (suspended_at is null or (suspend_reason is not null and length(suspend_reason) between 1 and 500)));

alter table workspaces add column if not exists ingest_disabled_source text;
alter table workspaces drop constraint if exists workspaces_ingest_disabled_source_check;
alter table workspaces add constraint workspaces_ingest_disabled_source_check
  check (ingest_disabled_source is null or ingest_disabled_source in ('admin', 'lock'));

create or replace function cvl_account_suspension(ws uuid) returns text
language sql stable security definer set search_path = '' as $$
  select a.suspend_kind from public.workspaces w join public.billing_accounts a on a.id = w.billing_account_id
   where w.id = ws and a.suspended_at is not null
$$;

do $gate$
begin
  if to_regprocedure('public.cvl_effective_plan(uuid, boolean)') is not null then
    execute $f$
create or replace function public.cvl_spend_block(ws uuid, platform_cap_usd numeric default null) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when public.cvl_account_suspension(ws) is not null then 'suspended'
    when public.cvl_platform_day_spend() >= coalesce(platform_cap_usd, 20) then 'platform'
    when exists (select 1 from public.workspaces w
                  where w.id = ws and public.cvl_effective_plan(w.billing_account_id) is not null)
         and public.cvl_account_balance(ws) <= 0 then 'credits'
  end
$$$f$;
  else
    execute $f$
create or replace function public.cvl_spend_block(ws uuid, platform_cap_usd numeric default null) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when public.cvl_account_suspension(ws) is not null then 'suspended'
    when public.cvl_platform_day_spend() >= coalesce(platform_cap_usd, 20) then 'platform'
    when exists (select 1 from public.workspaces w join public.billing_accounts a on a.id = w.billing_account_id
                  where w.id = ws and a.plan is not null)
         and public.cvl_account_balance(ws) <= 0 then 'credits'
  end
$$$f$;
  end if;
end $gate$;

create table if not exists account_notices (
  id                  uuid primary key default gen_random_uuid(),
  billing_account_id  uuid,
  workspace_id        uuid,
  kind                text not null check (kind in ('paused', 'suspended', 'trial', 'promo', 'amend')),
  message             text not null check (length(message) between 1 and 500),
  created_at          timestamptz not null default now(),
  created_by          uuid,
  cleared_at          timestamptz,
  cleared_by          uuid,
  check (billing_account_id is not null or workspace_id is not null)
);
create index if not exists account_notices_ws_open on account_notices (workspace_id) where cleared_at is null;
create index if not exists account_notices_acct_open on account_notices (billing_account_id) where cleared_at is null;
alter table account_notices enable row level security;

create table if not exists view_as_grants (
  jti              uuid primary key,
  actor_id         uuid not null,
  actor_email      text,
  workspace_id     uuid not null,
  reason           text not null check (length(reason) between 1 and 500),
  entry_code_hash  text not null unique,
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null,
  entered_at       timestamptz,
  ended_at         timestamptz,
  ip               text,
  check (expires_at > created_at and expires_at <= created_at + interval '30 minutes')
);
create index if not exists view_as_grants_created on view_as_grants (created_at desc);
alter table view_as_grants enable row level security;

create table if not exists amend_grants (
  id            uuid primary key default gen_random_uuid(),
  actor_id      uuid not null,
  workspace_id  uuid not null,
  reason        text not null check (length(reason) between 1 and 500),
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  ended_at      timestamptz,
  check (expires_at > created_at and expires_at <= created_at + interval '15 minutes')
);
alter table amend_grants enable row level security;

create table if not exists admin_reruns (
  id                  uuid primary key default gen_random_uuid(),
  kind                text not null check (kind = 'crawl'),
  source_id           uuid not null,
  rerun_id            uuid not null unique,
  workspace_id        uuid not null,
  billing_account_id  uuid,
  actor_id            uuid not null,
  reason              text check (reason is null or length(reason) <= 500),
  created_at          timestamptz not null default now(),
  refund_entry_id     uuid,
  refunded_credits    bigint,
  refunded_at         timestamptz
);
alter table admin_reruns enable row level security;

create or replace function cvl_refund_admin_rerun() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  charged bigint;
  entry uuid;
begin
  if new.status <> 'done' or old.status = 'done' then
    return null;
  end if;
  select * into r from public.admin_reruns where rerun_id = new.id and refunded_at is null for update;
  if not found then
    return null;
  end if;
  select coalesce(-sum(l.amount), 0)::bigint into charged
    from public.credit_ledger l
   where l.workspace_id = new.workspace_id and l.entry_type = 'spend' and l.action = 'crawl-pages'
     and l.created_at = now();
  if charged > 0 and r.billing_account_id is not null then
    perform 1 from public.billing_accounts a where a.id = r.billing_account_id for update;
    insert into public.credit_ledger
           (billing_account_id, workspace_id, entry_type, amount, action, actor_user_id, period, balance_after, reason)
    select r.billing_account_id, null, 'promo', charged, 'admin-rerun', r.actor_id,
           to_char(now() at time zone 'UTC', 'YYYY-MM'), coalesce(sum(l.amount), 0) + charged, 'Re-run by Convertlyft'
      from public.credit_ledger l where l.billing_account_id = r.billing_account_id
    returning id into entry;
  end if;
  update public.admin_reruns
     set refund_entry_id = entry, refunded_credits = greatest(charged, 0), refunded_at = now()
   where id = r.id;
  return null;
end $$;

drop trigger if exists seo_audit_runs_rerun_refund_trg on seo_audit_runs;
create trigger seo_audit_runs_rerun_refund_trg after update of status on seo_audit_runs
  for each row execute function cvl_refund_admin_rerun();

do $$
declare
  fn text;
begin
  foreach fn in array array['public.cvl_account_suspension(uuid)', 'public.cvl_refund_admin_rerun()'] loop
    execute format('revoke execute on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke execute on function %s from anon, authenticated', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('revoke execute on function %s from service_role', fn);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table account_notices, view_as_grants, amend_grants, admin_reruns from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on table account_notices, view_as_grants, amend_grants, admin_reruns from service_role';
  end if;

  foreach fn in array array['cvl_dashboard', 'cvl_admin'] loop
    if exists (select 1 from pg_roles where rolname = fn) then
      execute format('grant execute on function public.cvl_account_suspension(uuid) to %I', fn);
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select on table view_as_grants to cvl_dashboard;
  end if;

  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant execute on function public.cvl_spend_block(uuid, numeric) to cvl_admin;
    grant select, insert on table account_notices, view_as_grants, amend_grants, admin_reruns to cvl_admin;
    grant update (cleared_at, cleared_by) on table account_notices to cvl_admin;
    grant update (ended_at) on table view_as_grants, amend_grants to cvl_admin;
    grant select (suspended_at, suspend_kind, suspend_reason, suspended_by) on table billing_accounts to cvl_admin;
    grant update (suspended_at, suspend_kind, suspend_reason, suspended_by) on table billing_accounts to cvl_admin;
    grant select (name, site_url, seo_render, billing_account_id, created_at, heatmap_enabled,
                  ingest_disabled_at, ingest_disabled_source) on table workspaces to cvl_admin;
    grant update (ingest_disabled_at, ingest_disabled_source) on table workspaces to cvl_admin;
    grant update (name, site_url, heatmap_enabled) on table workspaces to cvl_admin;
    grant select (id, workspace_id, name, created_at, expires_at, last_used_at, revoked_at, client_id) on table api_tokens to cvl_admin;
    grant update (revoked_at) on table api_tokens to cvl_admin;
    grant select on table job_runs to cvl_admin;
    grant select (id, workspace_id, run_type, run_date, status, attempt, cost_usd, error, claimed_at, finished_at, created_at)
      on table operator_runs to cvl_admin;
    grant select (id, workspace_id, task_id, status, cost_usd, started_at, finished_at, provider, source)
      on table seo_audit_runs to cvl_admin;
    grant insert (workspace_id, task_id, status, cost_usd, provider, source) on table seo_audit_runs to cvl_admin;
    grant select (workspace_id, status, created_at) on table crawl_jobs to cvl_admin;
    grant select (workspace_id, login_kind) on table seo_site_access to cvl_admin;
  end if;
end $$;

comment on function public.cvl_account_suspension(uuid) is
  'NULL when the site''s billing account is not suspended, else ''soft'' or ''lock'' (0259, R16).';
comment on function public.cvl_spend_block(uuid, numeric) is
  'NULL = go. ''suspended'' (0259) before 0245''s ''platform'' and ''credits''. Asked before paid work starts.';
