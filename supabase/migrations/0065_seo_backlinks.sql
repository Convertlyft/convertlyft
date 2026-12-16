create table if not exists seo_backlink_snapshots (
  workspace_id           uuid not null references workspaces (id) on delete cascade,
  taken_on               date not null,
  target                 text not null,
  referring_domains      integer,
  referring_main_domains integer,
  backlinks              integer,
  broken_backlinks       integer,
  referring_pages        integer,
  first_seen             date,
  read_at                timestamptz not null default now(),
  primary key (workspace_id, taken_on)
);

create index if not exists idx_seo_backlink_snapshots_ws_taken
  on seo_backlink_snapshots (workspace_id, taken_on desc);

alter table seo_backlink_snapshots enable row level security;
