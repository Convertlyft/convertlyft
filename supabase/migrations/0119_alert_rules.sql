create table if not exists alert_rules (
  id                   uuid primary key default gen_random_uuid(),
  workspace_id         uuid not null references workspaces (id) on delete cascade,
  condition_key        text not null,
  subject              text not null default '',
  params               jsonb not null default '{}'::jsonb,
  channel              text not null default 'email',
  user_id              uuid,
  enabled              boolean not null default true,
  origin               text not null default 'custom',
  suggested_because    jsonb,
  dismissed_at         timestamptz,
  for_days             int not null default 1,
  throttle_days        int not null default 7,
  check_interval_days  int not null default 1,
  next_check_at        timestamptz,
  snoozed_until        timestamptz,
  state                text not null default 'ok',
  consecutive_breaches int not null default 0,
  last_checked_at      timestamptz,
  last_outcome         text,
  last_reason          jsonb,
  last_notified_at     timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'alert_rules_origin_check') then
    alter table alert_rules add constraint alert_rules_origin_check
      check (origin in ('suggested', 'custom'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'alert_rules_state_check') then
    alter table alert_rules add constraint alert_rules_state_check
      check (state in ('ok', 'pending', 'firing', 'inconclusive'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'alert_rules_outcome_check') then
    alter table alert_rules add constraint alert_rules_outcome_check
      check (last_outcome is null or last_outcome in ('fire', 'clear', 'inconclusive'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'alert_rules_channel_check') then
    alter table alert_rules add constraint alert_rules_channel_check
      check (channel <> '');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'alert_rules_windows_check') then
    alter table alert_rules add constraint alert_rules_windows_check
      check (for_days >= 1 and throttle_days >= 1 and check_interval_days >= 1);
  end if;
end $$;

create unique index if not exists idx_alert_rules_identity
  on alert_rules (
    workspace_id, condition_key, subject, channel,
    coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

create index if not exists idx_alert_rules_ws on alert_rules (workspace_id, condition_key);

create table if not exists alert_checks (
  id            uuid primary key default gen_random_uuid(),
  alert_rule_id uuid not null references alert_rules (id) on delete cascade,
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  period_end    date not null,
  checked_at    timestamptz not null,
  outcome       text not null,
  reason        jsonb not null default '{}'::jsonb,
  state_before  text not null,
  state_after   text not null,
  notification  text not null,
  suppressed    text
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'alert_checks_outcome_check') then
    alter table alert_checks add constraint alert_checks_outcome_check
      check (outcome in ('fire', 'clear', 'inconclusive'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'alert_checks_notification_check') then
    alter table alert_checks add constraint alert_checks_notification_check
      check (notification in ('none', 'fire', 'resolve'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'alert_checks_suppressed_check') then
    alter table alert_checks add constraint alert_checks_suppressed_check
      check (suppressed is null or suppressed in
        ('disabled', 'dismissed', 'snoozed', 'pending', 'throttled'));
  end if;
end $$;

create unique index if not exists idx_alert_checks_rule_period
  on alert_checks (alert_rule_id, period_end);

create index if not exists idx_alert_checks_ws
  on alert_checks (workspace_id, period_end desc);

create table if not exists alert_notifications (
  check_id     uuid not null references alert_checks (id) on delete cascade,
  recipient    text not null,
  workspace_id uuid not null references workspaces (id) on delete cascade,
  transition   text not null,
  status       text not null,
  error        text,
  attempted_at timestamptz not null,
  primary key (check_id, recipient)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'alert_notifications_transition_check') then
    alter table alert_notifications add constraint alert_notifications_transition_check
      check (transition in ('fire', 'resolve'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'alert_notifications_status_check') then
    alter table alert_notifications add constraint alert_notifications_status_check
      check (status in (
        'sent', 'failed',
        'skipped_no_recipients', 'skipped_unmailable', 'skipped_unsupported_channel'
      ));
  end if;
end $$;

create index if not exists idx_alert_notifications_ws
  on alert_notifications (workspace_id, attempted_at desc);

alter table alert_rules         enable row level security;
alter table alert_checks        enable row level security;
alter table alert_notifications enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'alert_rules'
      and policyname = 'members read own alert rules'
  ) then
    create policy "members read own alert rules"
      on alert_rules for select
      using (is_workspace_member(workspace_id));
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'alert_checks'
      and policyname = 'members read own alert checks'
  ) then
    create policy "members read own alert checks"
      on alert_checks for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on alert_rules, alert_checks to authenticated;
    revoke all on alert_notifications from authenticated;
  end if;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on alert_rules, alert_checks from anon;
    revoke all on alert_notifications from anon;
  end if;
end $$;
