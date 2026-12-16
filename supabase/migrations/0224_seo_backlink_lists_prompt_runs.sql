create table if not exists seo_backlink_lists (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  kind         text not null,
  taken_on     date not null,
  target       text not null,
  total_count  integer,
  rows         jsonb not null default '[]'::jsonb,
  cost_usd     numeric(12, 6) not null default 0,
  read_at      timestamptz not null default now(),
  primary key (workspace_id, kind, taken_on)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_backlink_lists_kind_check') then
    alter table seo_backlink_lists add constraint seo_backlink_lists_kind_check
      check (kind in ('domains', 'backlinks', 'pages'));
  end if;
end $$;

create table if not exists seo_prompt_runs (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  run_id       uuid not null,
  taken_on     date not null,
  asked_at     timestamptz not null default now(),
  prompt       text not null,
  look_for     text,
  model        text not null,
  model_name   text,
  web_search   boolean not null default false,
  status       text not null,
  answer       text,
  citations    jsonb not null default '[]'::jsonb,
  mentioned    boolean,
  cost_usd     numeric(12, 6) not null default 0
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_prompt_runs_status_check') then
    alter table seo_prompt_runs add constraint seo_prompt_runs_status_check
      check (status in ('answered', 'failed', 'skipped'));
  end if;
end $$;

create index if not exists idx_seo_prompt_runs_ws_asked
  on seo_prompt_runs (workspace_id, asked_at desc);

create table if not exists seo_press_claims (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  action       text not null,
  target       text not null,
  claimed_at   timestamptz not null default now(),
  primary key (workspace_id, action, target)
);

alter table seo_backlink_lists enable row level security;
alter table seo_prompt_runs enable row level security;
alter table seo_press_claims enable row level security;
do $$
begin
  revoke all on seo_backlink_lists from anon, authenticated;
  revoke all on seo_prompt_runs from anon, authenticated;
  revoke all on seo_press_claims from anon, authenticated;
exception when undefined_object then
  null;
end $$;
