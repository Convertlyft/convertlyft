create table releases (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  release      text not null,
  created_at   timestamptz not null default now(),
  primary key (workspace_id, release)
);

create table source_maps (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  release      text not null,
  file         text not null,
  map          text not null,
  uploaded_at  timestamptz not null default now(),
  primary key (workspace_id, release, file)
);

alter table releases enable row level security;
alter table source_maps enable row level security;
