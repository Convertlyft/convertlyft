set lock_timeout = '3s';

alter table billing_accounts add column if not exists plan_change_at timestamptz;
alter table billing_accounts add column if not exists plan_change_to text;
alter table billing_accounts add column if not exists plan_change_move uuid;
alter table billing_accounts add column if not exists plan_change_held_since timestamptz;

comment on column billing_accounts.plan_change_at is
  'When a plan change was claimed (0447). NULL = none in flight. Older than 5 minutes = its outcome was never known; reconciled on the next change.';
comment on column billing_accounts.plan_change_to is
  'The tier that change asked Stripe for, as plan/interval/visits (0447), so a reconcile can tell whether it landed.';
comment on column billing_accounts.plan_change_held_since is
  'When the change was FIRST held unconfirmed (0447): kept across reclaims (which refresh plan_change_at); cleared when it settles. plan_change_stuck pages after 24 h.';
comment on column billing_accounts.plan_change_move is
  'The price book move that priced that change (0447), so a reconcile completes that one (CF-06).';

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant select (stripe_subscription_id, plan_change_at) on table public.billing_accounts to cvl_admin;
    grant update (plan_change_at) on table public.billing_accounts to cvl_admin;
    revoke update (plan_change_to, plan_change_move) on table public.billing_accounts from cvl_admin;
  end if;
end $$;
