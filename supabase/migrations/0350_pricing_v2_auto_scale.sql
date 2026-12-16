alter table public.billing_accounts add column if not exists auto_scale_cap_usd numeric(10, 2);
alter table public.billing_accounts drop constraint if exists billing_accounts_auto_scale_cap_check;
alter table public.billing_accounts add constraint billing_accounts_auto_scale_cap_check
  check (auto_scale_cap_usd is null or auto_scale_cap_usd > 0);

alter table public.lifecycle_email_log drop constraint if exists lifecycle_email_log_kind_check;
alter table public.lifecycle_email_log add constraint lifecycle_email_log_kind_check check (kind in (
  'tag_sending', 'nothing_arrived', 'credits_low', 'credits_spent',
  'plan_started', 'plan_changed', 'plan_cancelled', 'payment_failed',
  'quiet_account', 'meter_near', 'meter_over', 'auto_topup',
  'seo_plans_ready',
  'auto_scale_soon', 'auto_scaled', 'step_nudge', 'step_down_hint'));

alter table public.billing_accounts add column if not exists auto_scaled_at timestamptz;
alter table public.billing_accounts add column if not exists auto_scaled_from integer;
