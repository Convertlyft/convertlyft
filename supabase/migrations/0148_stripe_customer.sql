alter table workspaces add column if not exists stripe_customer_id text;

comment on column workspaces.stripe_customer_id is
  'Stripe customer id (cus_…) from the first completed Checkout, sandbox only. '
  'NULL = nobody has completed a Checkout for this workspace; the Billing room '
  'then offers no billing-portal link.';

alter table stripe_events drop constraint if exists stripe_events_applied_check;
alter table stripe_events add constraint stripe_events_applied_check
  check (applied in ('plan', 'topup', 'cancel'));
