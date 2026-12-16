alter table workspaces add column if not exists stripe_subscription_id text;
alter table workspaces add column if not exists plan_changed_at timestamptz;

comment on column workspaces.stripe_subscription_id is
  'The Stripe subscription the current plan belongs to (0238, SEC-06). A deletion naming another id is stale.';
comment on column workspaces.plan_changed_at is
  'Stripe event time of the last plan change (0238, SEC-06). A deletion created before it is stale.';
