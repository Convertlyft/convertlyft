create table if not exists seo_keyword_research (
  id            uuid not null primary key default gen_random_uuid(),
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  seed          text not null,
  location_code integer not null,
  language_code text not null,
  results       jsonb not null default '[]'::jsonb,
  cost_usd      numeric(12, 6) not null default 0,
  taken_on      date not null,
  read_at       timestamptz not null default now()
);

create index if not exists idx_seo_keyword_research_ws_taken
  on seo_keyword_research (workspace_id, taken_on desc);

alter table seo_keyword_research enable row level security;
