do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select (id, move_id, billing_account_id, kind, due_at, status) on public.price_book_notices to cvl_cron;
    grant update (status, detail, sent_at, email_log_resend_id) on public.price_book_notices to cvl_cron;
    grant select (id, status, from_version, to_version, from_plan, to_plan, to_visits, to_interval, effective_at)
      on public.price_book_moves to cvl_cron;
    grant select (version, label, status, based_on, credit_multiplier, pack_credits, pack_usd, field_modes,
                  effective_at, published_at, grandfather, tier_map, notice_days)
      on public.price_book_versions to cvl_cron;
    grant select (version, plan, step_visits, legacy, price_usd_monthly, price_usd_yearly, credits_per_month,
                  visits_per_month, pages_per_month, event_retention_months)
      on public.price_book_plans to cvl_cron;
    grant select (plan, rank) on public.plan_tiers to cvl_cron;
    grant execute on function public.cvl_price_book_accounts() to cvl_cron;
  end if;
end $$;
