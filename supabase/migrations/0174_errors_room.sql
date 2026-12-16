alter table issue_groups add column if not exists kind text not null default 'exception';
alter table issue_groups add column if not exists owner text not null default 'unknown';
alter table issue_groups add column if not exists owner_reason text;
alter table issue_groups add column if not exists owner_source text not null default 'rule';
alter table issue_groups add column if not exists rules_version text;
alter table issue_groups add column if not exists status text not null default 'new';
alter table issue_groups add column if not exists substatus text;
alter table issue_groups add column if not exists resolved_at timestamptz;
alter table issue_groups add column if not exists snooze_until timestamptz;
alter table issue_groups add column if not exists snooze_condition jsonb;
alter table issue_groups add column if not exists merged_into text;
alter table issue_groups add column if not exists forecast jsonb;
alter table issue_groups add column if not exists fix_marked_at timestamptz;
alter table issue_groups add column if not exists fix_marker_source text;
alter table issue_groups add column if not exists fix_baseline jsonb;
alter table issue_groups add column if not exists rule_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'issue_groups_kind_check') then
    alter table issue_groups add constraint issue_groups_kind_check
      check (kind in ('exception', 'resource', 'request'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'issue_groups_owner_check') then
    alter table issue_groups add constraint issue_groups_owner_check
      check (owner in ('yours', 'apps', 'platform', 'unknown', 'ours', 'browser', 'network'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'issue_groups_owner_source_check') then
    alter table issue_groups add constraint issue_groups_owner_source_check
      check (owner_source in ('rule', 'jev', 'owner'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'issue_groups_status_check') then
    alter table issue_groups add constraint issue_groups_status_check
      check (status in ('new', 'ongoing', 'escalating', 'regressed', 'resolved', 'ignored'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'issue_groups_substatus_check') then
    alter table issue_groups add constraint issue_groups_substatus_check
      check (substatus is null or substatus in
        ('until_escalating', 'until_condition', 'forever', 'by_rule', 'stayed_fixed', 'quiet'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'issue_groups_fix_marker_source_check') then
    alter table issue_groups add constraint issue_groups_fix_marker_source_check
      check (fix_marker_source is null or fix_marker_source in ('pr_merged', 'commit', 'button', 'mcp'));
  end if;
end $$;

create index if not exists idx_issue_groups_ws_status_lastseen
  on issue_groups (workspace_id, status, last_seen desc);

alter table events_v2 add column if not exists issue_fingerprint text;

create index if not exists idx_events_v2_issue_fingerprint
  on events_v2 (workspace_id, issue_fingerprint, occurred_at)
  where issue_fingerprint is not null;

create table if not exists issue_activity (
  id           uuid not null primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  fingerprint  text not null,
  at           timestamptz not null default now(),
  actor        text not null,
  user_id      uuid,
  kind         text not null,
  from_value   text,
  to_value     text,
  detail       jsonb not null default '{}'::jsonb
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'issue_activity_actor_check') then
    alter table issue_activity add constraint issue_activity_actor_check
      check (actor in ('system', 'owner', 'jev', 'github', 'mcp'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'issue_activity_kind_check') then
    alter table issue_activity add constraint issue_activity_kind_check
      check (kind in ('state', 'owner', 'jev_call', 'merge', 'unmerge', 'fix_marker', 'rule', 'note'));
  end if;
end $$;

create index if not exists idx_issue_activity_ws_fingerprint_at
  on issue_activity (workspace_id, fingerprint, at desc);

create index if not exists idx_issue_activity_kind_at
  on issue_activity (kind, at desc);

alter table issue_activity enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'issue_activity'
      and policyname = 'members read own issue activity'
  ) then
    create policy "members read own issue activity"
      on issue_activity for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;

create table if not exists error_owner_rules (
  id           uuid not null primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  match        text not null,
  value        text not null,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  removed_at   timestamptz,
  match_count  integer not null default 0
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'error_owner_rules_match_check') then
    alter table error_owner_rules add constraint error_owner_rules_match_check
      check (match in ('message', 'host'));
  end if;
end $$;

alter table error_owner_rules enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'error_owner_rules'
      and policyname = 'members read own error owner rules'
  ) then
    create policy "members read own error owner rules"
      on error_owner_rules for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;

create table if not exists error_owner_signatures (
  id                       uuid not null primary key default gen_random_uuid(),
  host                     text not null,
  path_prefix              text not null default '/',
  outcome                  text not null,
  learned_from_workspace   uuid,
  learned_from_fingerprint text,
  created_at               timestamptz not null default now(),
  removed_at               timestamptz
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'error_owner_signatures_outcome_check') then
    alter table error_owner_signatures add constraint error_owner_signatures_outcome_check
      check (outcome in ('apps', 'platform', 'browser', 'network'));
  end if;
end $$;

create unique index if not exists idx_error_owner_signatures_host_path
  on error_owner_signatures (host, path_prefix)
  where removed_at is null;

alter table error_owner_signatures enable row level security;

create table if not exists error_owner_predictions (
  id            uuid not null primary key default gen_random_uuid(),
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  fingerprint   text not null,
  predicted     text not null,
  source        text not null,
  reason        text,
  rules_version text,
  predicted_at  timestamptz not null default now(),
  truth         text,
  truth_at      timestamptz,
  truth_by      uuid
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'error_owner_predictions_source_check') then
    alter table error_owner_predictions add constraint error_owner_predictions_source_check
      check (source in ('rule', 'jev'));
  end if;
end $$;

create index if not exists idx_error_owner_predictions_ws_fingerprint
  on error_owner_predictions (workspace_id, fingerprint);

alter table error_owner_predictions enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'error_owner_predictions'
      and policyname = 'members read own error owner predictions'
  ) then
    create policy "members read own error owner predictions"
      on error_owner_predictions for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;

create table if not exists device_marks (
  id           uuid not null primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  label        text not null,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  revoked_at   timestamptz,
  last_seen_at timestamptz
);

alter table device_marks enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'device_marks'
      and policyname = 'members read own device marks'
  ) then
    create policy "members read own device marks"
      on device_marks for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;

create table if not exists error_backfill_runs (
  id            uuid not null primary key default gen_random_uuid(),
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  ran_at        timestamptz not null default now(),
  rules_version text,
  before        jsonb not null,
  after         jsonb not null,
  dismissed_at  timestamptz,
  dismissed_by  uuid
);

alter table error_backfill_runs enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'error_backfill_runs'
      and policyname = 'members read own error backfill runs'
  ) then
    create policy "members read own error backfill runs"
      on error_backfill_runs for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;
