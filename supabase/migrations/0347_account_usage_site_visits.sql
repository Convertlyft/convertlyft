alter table account_usage_month add column if not exists site_visits jsonb not null default '{}'::jsonb;

comment on column account_usage_month.site_visits is
  'Each site''s visits this month, {workspace_id: visits}, summing to visits (0347). Read by the replay admission for the per-site 2x rule.';
