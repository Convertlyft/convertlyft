create table if not exists event_meanings (
  workspace_id      uuid not null references workspaces (id) on delete cascade,
  event_key         text not null check (event_key <> '' and length(event_key) <= 200),
  status            text not null check (status in ('confirmed', 'estimated', 'needs_you', 'not_sorted')),
  meaning           text check (meaning in ('conversion', 'intent_step', 'engagement', 'noise')),
  candidates        text[],
  facts             jsonb not null default '{}'::jsonb,
  not_sorted_reason text check (not_sorted_reason in ('not_read_yet')),
  props_sig         text not null check (props_sig ~ '^[0-9a-f]{64}$'),
  facts_meaning     text,
  asked_meaning     text,
  asked_sig         text,
  system_reading    jsonb,
  set_by            text not null default 'system' check (set_by in ('you', 'teammate', 'app', 'system')),
  set_by_user       uuid,
  set_by_token      uuid,
  set_by_label      text,
  sessions          int not null default 0,
  events            int not null default 0,
  window_days       int not null default 30,
  read_at           timestamptz not null default now(),
  confirmed_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  primary key (workspace_id, event_key),
  check ((status in ('confirmed', 'estimated') and meaning is not null) or (status in ('needs_you', 'not_sorted') and meaning is null)),
  check ((status = 'needs_you') = (candidates is not null)),
  check ((status = 'not_sorted') = (not_sorted_reason is not null))
);

create table if not exists event_meaning_scans (
  workspace_id  uuid primary key references workspaces (id) on delete cascade,
  scanned_at    timestamptz not null default now(),
  keys          int not null default 0,
  site_visits   int not null default 0,
  site_pages    int not null default 0,
  window_days   int not null default 30
);

alter table event_meanings enable row level security;
alter table event_meaning_scans enable row level security;

do $$
begin
  revoke all on event_meanings, event_meaning_scans from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on event_meanings, event_meaning_scans from cvl_dashboard;
    grant select, update on event_meanings to cvl_dashboard;
    grant select on event_meaning_scans to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on event_meanings, event_meaning_scans from cvl_cron;
    grant select, insert, update on event_meanings to cvl_cron;
    grant select, insert, update on event_meaning_scans to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on event_meanings, event_meaning_scans from cvl_eraser;
    grant select (set_by_user, workspace_id), update (set_by_user), delete on event_meanings to cvl_eraser;
    grant select (workspace_id), delete on event_meaning_scans to cvl_eraser;
  end if;
end $$;
