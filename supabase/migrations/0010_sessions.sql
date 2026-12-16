create table sessions (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  session_id    text not null,
  visitor_id    uuid not null references visitors (id) on delete cascade,
  started_at    timestamptz not null,
  last_at       timestamptz not null,
  entry_path    text,
  exit_path     text,
  entry_channel text,
  event_count   integer not null default 0,
  engaged_ms    integer not null default 0,
  converted     boolean not null default false,
  crashed       boolean not null default false,
  primary key (workspace_id, session_id)
);

create index idx_sessions_ws_started on sessions (workspace_id, started_at desc);

alter table sessions enable row level security;

create policy "members read own sessions"
  on sessions for select
  using (is_workspace_member(workspace_id));
