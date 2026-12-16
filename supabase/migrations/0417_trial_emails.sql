set lock_timeout = '3s';
set statement_timeout = '30s';

alter table public.lifecycle_email_log drop constraint if exists lifecycle_email_log_kind_check;
alter table public.lifecycle_email_log add constraint lifecycle_email_log_kind_check check (kind in (
  'tag_sending', 'nothing_arrived', 'credits_low', 'credits_spent',
  'plan_started', 'plan_changed', 'plan_cancelled', 'payment_failed',
  'quiet_account', 'meter_near', 'meter_over', 'auto_topup',
  'seo_plans_ready',
  'auto_scale_soon', 'auto_scaled', 'step_nudge', 'step_down_hint',
  'trial_midway', 'trial_ending', 'trial_ended'));

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select (id, billing_account_id, plan_visits, source, reason, starts_at, ends_at) on table public.plan_overrides to cvl_cron;
  end if;
end $$;
