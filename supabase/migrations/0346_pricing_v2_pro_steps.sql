alter table public.billing_accounts drop constraint if exists billing_accounts_plan_visits_scale_check;
alter table public.billing_accounts add constraint billing_accounts_plan_visits_scale_check
  check (plan_visits is null or plan in ('scale', 'pro'));

alter table public.billing_accounts drop constraint if exists billing_accounts_pending_visits_check;
alter table public.billing_accounts add constraint billing_accounts_pending_visits_check
  check (pending_plan_visits is null or (pending_plan in ('scale', 'pro') and pending_plan_visits > 0));

do $m$ begin
  if to_regclass('public.price_book_plans') is not null then
    alter table public.price_book_plans drop constraint if exists price_book_plans_check;
    alter table public.price_book_plans add constraint price_book_plans_check
      check (case plan when 'scale' then step_visits > 0 when 'pro' then true else step_visits = 0 end);
  end if;
end $m$;
