set local lock_timeout = '3s';
set local statement_timeout = '30s';

create table if not exists errors_room_snapshot (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  from_day     date not null,
  to_day       date not null,
  built_at     timestamptz not null default now(),
  computed_at  timestamptz not null default now(),
  stats        jsonb not null,
  max_age_min  int not null default 15,
  merges       text not null default '',
  primary key (workspace_id, from_day, to_day)
);
alter table errors_room_snapshot add column if not exists computed_at timestamptz not null default now();
alter table errors_room_snapshot add column if not exists max_age_min int not null default 15;
alter table errors_room_snapshot add column if not exists merges text not null default '';

alter table errors_room_snapshot enable row level security;

do $$
begin
  revoke all on errors_room_snapshot from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on errors_room_snapshot from cvl_dashboard;
    grant select on errors_room_snapshot to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on errors_room_snapshot from cvl_cron;
    grant select, insert, update, delete on errors_room_snapshot to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on errors_room_snapshot from cvl_eraser;
    grant select (workspace_id), delete on errors_room_snapshot to cvl_eraser;
  end if;
end $$;
