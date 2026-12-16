create table if not exists destinations (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,

  kind         text not null,

  label        text not null,

  config       jsonb not null default '{}'::jsonb,

  target_key   text not null,

  severity_threshold text not null default 'high_impact',

  enabled      boolean not null default true,

  last_attempt_at timestamptz,

  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),

  unique (workspace_id, kind, target_key)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'destinations_kind_check') then
    alter table destinations add constraint destinations_kind_check
      check (kind in ('slack', 'webhook', 'telegram', 'email'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'destinations_threshold_check') then
    alter table destinations add constraint destinations_threshold_check
      check (severity_threshold in ('high_impact', 'everything'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'destinations_label_check') then
    alter table destinations add constraint destinations_label_check
      check (length(label) between 1 and 120);
  end if;
end $$;

create index if not exists idx_destinations_ws_enabled
  on destinations (workspace_id, enabled);

create table if not exists destination_deliveries (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  destination_id uuid not null references destinations (id) on delete cascade,

  finding_id     uuid references insights (id) on delete set null,

  stable_key     text,

  reason         text not null,

  outcome        text not null,

  because        text not null,

  detail         text,

  status_code    integer,

  payload_version integer not null default 1,

  dedupe_bucket  text,

  attempted_at   timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'destination_deliveries_reason_check') then
    alter table destination_deliveries add constraint destination_deliveries_reason_check
      check (reason in ('finding', 'test', 'sent_by_hand'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'destination_deliveries_outcome_check') then
    alter table destination_deliveries add constraint destination_deliveries_outcome_check
      check (outcome in ('delivered', 'failed', 'skipped'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'destination_deliveries_because_check') then
    alter table destination_deliveries add constraint destination_deliveries_because_check
      check (length(because) > 0);
  end if;
end $$;

create unique index if not exists uq_destination_deliveries_no_double_send
  on destination_deliveries (destination_id, stable_key, dedupe_bucket)
  where outcome = 'delivered' and reason = 'finding' and dedupe_bucket is not null;

create index if not exists idx_destination_deliveries_recent
  on destination_deliveries (destination_id, attempted_at desc);

create index if not exists idx_destination_deliveries_ws_attempted
  on destination_deliveries (workspace_id, attempted_at desc);

alter table destinations enable row level security;
alter table destination_deliveries enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on destinations from anon, authenticated;
    revoke all on destination_deliveries from anon, authenticated;
  end if;
end $$;
