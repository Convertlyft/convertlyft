alter table workspaces add column if not exists plan_interval text
  check (plan_interval in ('month', 'year'));

comment on column workspaces.plan_interval is
  'How the tier on file is billed: month or year, from the Stripe subscription''s '
  'metadata via the webhook. NULL = nobody has said (no paid subscription on file).';
