set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table public.lifecycle_email_log drop constraint if exists lifecycle_email_log_kind_check;
alter table public.lifecycle_email_log add constraint lifecycle_email_log_kind_check check (kind in (
  'tag_sending', 'nothing_arrived', 'credits_low', 'credits_spent',
  'plan_started', 'plan_changed', 'plan_cancelled', 'payment_failed',
  'quiet_account', 'meter_near', 'meter_over', 'auto_topup',
  'seo_plans_ready',
  'auto_scale_soon', 'auto_scaled', 'step_nudge', 'step_down_hint',
  'trial_midway', 'trial_ending', 'trial_ended',
  'trial_reoffer',
  'monthly_limit_needed'));

alter table public.billing_accounts add column if not exists plan_change_limit numeric(10,2);
alter table public.billing_accounts add column if not exists plan_change_limit_was numeric(10,2);
comment on column public.billing_accounts.plan_change_limit is
  'The monthly limit the plan change in flight asked for (0511, CVL-588): stored when it settles as applied. NULL = none.';
comment on column public.billing_accounts.plan_change_limit_was is
  'auto_scale_cap_usd when that change was claimed (0511): the limit is stored only if it is still this (compare-and-set).';

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select (id, plan, plan_visits, plan_interval, billing_source, stripe_subscription_id,
                  auto_scale_cap_usd, stripe_customer_id, pending_plan, stripe_schedule_id, auto_scaled_at, auto_scaled_from)
      on table public.billing_accounts to cvl_cron;
  end if;
end $$;
