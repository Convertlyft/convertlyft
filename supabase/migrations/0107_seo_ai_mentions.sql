create table if not exists seo_ai_mention_pulls (
  id           uuid not null primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  taken_on     date not null,
  query        text not null,
  cost_usd     numeric(12, 6) not null default 0,
  read_at      timestamptz not null default now()
);

create table if not exists seo_ai_mentions (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  taken_on     date not null,
  pull_id      uuid not null references seo_ai_mention_pulls (id) on delete cascade,
  platform     text not null,
  question     text,
  mentioned    boolean not null,
  sources      jsonb not null default '[]'::jsonb,
  answer_excerpt text
);

create index if not exists idx_seo_ai_mentions_ws_taken
  on seo_ai_mentions (workspace_id, taken_on desc);

alter table seo_ai_mention_pulls enable row level security;
alter table seo_ai_mentions enable row level security;
