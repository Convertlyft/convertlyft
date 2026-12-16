create table if not exists seo_keyword_discovery_pulls (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  taken_on      date not null,
  source        text not null check (source in ('ranked', 'gap')),
  target_domain text not null,
  location_code integer not null,
  language_code text not null,
  rivals        text[] not null default '{}',
  status        text not null default 'ok' check (status in ('ok', 'failed')),
  failed_reason text,
  rows_stored   integer not null default 0,
  cost_usd      numeric(12, 6) not null default 0,
  read_at       timestamptz not null default now(),
  primary key (workspace_id, taken_on, source)
);

create table if not exists seo_keyword_discoveries (
  workspace_id      uuid not null references workspaces (id) on delete cascade,
  taken_on          date not null,
  source            text not null check (source in ('ranked', 'gap')),
  keyword           text not null,
  rival_domain      text not null default '',
  volume            integer,
  provider_position integer,
  url               text,
  primary key (workspace_id, taken_on, source, keyword, rival_domain),
  foreign key (workspace_id, taken_on, source)
    references seo_keyword_discovery_pulls (workspace_id, taken_on, source)
    on delete cascade
);

create index if not exists idx_seo_keyword_discoveries_ws_taken
  on seo_keyword_discoveries (workspace_id, taken_on desc);

alter table seo_keyword_discovery_pulls enable row level security;
alter table seo_keyword_discoveries enable row level security;
do $$
begin
  revoke all on seo_keyword_discovery_pulls from anon, authenticated;
  revoke all on seo_keyword_discoveries from anon, authenticated;
exception when undefined_object then
  null;
end $$;

comment on table seo_keyword_discovery_pulls is
  'One row per keyword-discovery attempt (workspace, day, source). A FAILED pull is recorded here so the screen can say "could not read" instead of showing an empty list that reads as "you rank for nothing".';
comment on column seo_keyword_discoveries.provider_position is
  'The position in the PROVIDER''S database — ours for a ranked row, the rival''s for a gap row. Never a position this product measured; the rank tracker is the only thing that does.';
