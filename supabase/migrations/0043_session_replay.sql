alter table workspaces add column if not exists replay_enabled boolean not null default false;

create table if not exists replay_recordings (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  session_id    text not null,
  started_at    timestamptz not null,
  last_at       timestamptz not null,
  chunk_count   integer not null default 0,
  bytes         integer not null default 0,
  truncated     boolean not null default false,
  primary key (workspace_id, session_id)
);

create table if not exists replay_chunks (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  session_id    text not null,
  seq           integer not null,
  payload       text not null,
  occurred_at   timestamptz not null,
  received_at   timestamptz not null default now(),
  primary key (workspace_id, session_id, seq)
);

create index if not exists idx_replay_recordings_ws_started
  on replay_recordings (workspace_id, started_at desc);
create index if not exists idx_replay_chunks_ws_occurred
  on replay_chunks (workspace_id, occurred_at);

alter table replay_recordings enable row level security;
alter table replay_chunks enable row level security;
