alter table billing_accounts add column if not exists plan_period_end timestamptz;
alter table billing_accounts add column if not exists plan_cancel_at_period_end boolean not null default false;
alter table billing_accounts add column if not exists payment_failed_at timestamptz;
alter table billing_accounts add column if not exists pending_plan text;
alter table billing_accounts add column if not exists pending_plan_visits integer;
alter table billing_accounts add column if not exists pending_interval text;
alter table billing_accounts add column if not exists stripe_schedule_id text;

comment on column billing_accounts.plan_period_end is
  'When the current paid period ends (0270), from Stripe''s subscription events. NULL = no paid period on file.';
comment on column billing_accounts.plan_cancel_at_period_end is
  'True when Stripe will end the subscription at plan_period_end (0270): the owner cancelled, or dunning ran out.';
comment on column billing_accounts.payment_failed_at is
  'The earliest unpaid invoice of the current failure run (0270); cleared by the next paid invoice. 7-day grace, then the sweep cancels.';
comment on column billing_accounts.pending_plan is
  'A cheaper tier scheduled on Stripe for the period end (0270). The plan column moves when Stripe reports it; this is the note.';
comment on column billing_accounts.stripe_schedule_id is
  'The Stripe subscription schedule carrying the pending change (0270); released by "keep plan".';

alter table billing_accounts drop constraint if exists billing_accounts_pending_plan_check;
alter table billing_accounts add constraint billing_accounts_pending_plan_check
  check (pending_plan is null or pending_plan in ('free', 'pro', 'scale'));
alter table billing_accounts drop constraint if exists billing_accounts_pending_interval_check;
alter table billing_accounts add constraint billing_accounts_pending_interval_check
  check (pending_interval is null or pending_interval in ('month', 'year'));
alter table billing_accounts drop constraint if exists billing_accounts_pending_visits_check;
alter table billing_accounts add constraint billing_accounts_pending_visits_check
  check (pending_plan_visits is null or (pending_plan = 'scale' and pending_plan_visits > 0));

create table if not exists plan_change_requests (
  id                  bigserial primary key,
  billing_account_id  uuid not null references billing_accounts (id) on delete cascade,
  workspace_id        uuid references workspaces (id) on delete set null,
  actor_user_id       uuid,
  kind                text not null check (kind in ('downgrade', 'cancel', 'keep')),
  from_plan           text,
  from_visits         integer,
  from_interval       text,
  to_plan             text,
  to_visits           integer,
  to_interval         text,
  reasons             text[] not null default '{}',
  note                text check (note is null or length(note) <= 500),
  created_at          timestamptz not null default now()
);
comment on table plan_change_requests is
  'Why an owner downgraded, cancelled or kept a plan (0270, spec §5.6), with the tiers before and after. A record, never a trigger.';
create index if not exists plan_change_requests_account_idx on plan_change_requests (billing_account_id, created_at desc);
alter table plan_change_requests enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table plan_change_requests from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table plan_change_requests to cvl_dashboard;
    grant usage on sequence plan_change_requests_id_seq to cvl_dashboard;
  end if;
end $$;

alter table stripe_events drop constraint if exists stripe_events_applied_check;
alter table stripe_events add constraint stripe_events_applied_check
  check (applied in ('plan', 'topup', 'cancel', 'payment_failed', 'renewal'));

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant select (credits) on stripe_events to cvl_local_ro;
  end if;
end $$;

alter table lifecycle_email_log drop constraint if exists lifecycle_email_log_kind_check;
alter table lifecycle_email_log add constraint lifecycle_email_log_kind_check check (kind in (
  'tag_sending', 'nothing_arrived', 'credits_low', 'credits_spent',
  'plan_started', 'plan_changed', 'plan_cancelled', 'payment_failed',
  'quiet_account', 'meter_near', 'meter_over', 'auto_topup'));
