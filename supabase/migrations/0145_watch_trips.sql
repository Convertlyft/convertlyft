create table if not exists watch_trips (
  id            uuid not null primary key default gen_random_uuid(),
  workspace_id  uuid not null references workspaces (id) on delete cascade,

  trip_key      text not null,
  kind          text not null,
  severity      smallint not null default 2,

  what          text not null,

  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  notified_at   timestamptz,
  cleared_at    timestamptz
);

create unique index if not exists idx_watch_trips_key
  on watch_trips (workspace_id, trip_key) where cleared_at is null;

create index if not exists idx_watch_trips_unnotified
  on watch_trips (workspace_id, notified_at, severity) where cleared_at is null;

comment on table watch_trips is
  'What the watcher noticed. One row per thing rather than per sweep — see docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md §8.';
comment on column watch_trips.what is
  'The trigger''s own description of what it saw. Never a conclusion about the site; the narration writes that, under voice.md.';

alter table watch_trips enable row level security;
