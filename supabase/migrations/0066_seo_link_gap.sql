create table if not exists seo_link_gap_pulls (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  taken_on      date not null,
  tenant_domain text not null,
  competitors   text[] not null default '{}',
  dropped       text[] not null default '{}',
  read_at       timestamptz not null default now(),
  primary key (workspace_id, taken_on)
);

create table if not exists seo_link_gaps (
  workspace_id     uuid not null references workspaces (id) on delete cascade,
  taken_on         date not null,
  referring_domain text not null,
  links_to         text[] not null,
  missing_from     text[] not null,
  primary key (workspace_id, taken_on, referring_domain),
  foreign key (workspace_id, taken_on)
    references seo_link_gap_pulls (workspace_id, taken_on) on delete cascade
);

create index if not exists idx_seo_link_gaps_ws_taken
  on seo_link_gaps (workspace_id, taken_on desc);

alter table seo_link_gap_pulls enable row level security;
alter table seo_link_gaps enable row level security;
