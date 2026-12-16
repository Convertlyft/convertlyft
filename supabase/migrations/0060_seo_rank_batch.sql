create table if not exists seo_rank_targets (
  workspace_id  uuid not null primary key references workspaces (id) on delete cascade,
  target_domain text not null,
  depth         integer not null,
  location_code integer not null,
  language_code text not null,
  device        text not null,
  keywords      text[] not null default '{}',
  updated_at    timestamptz not null default now()
);

create table if not exists seo_rank_intents (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  tag           text not null,
  run_date      date not null,
  keyword       text not null,
  location_code integer not null,
  language_code text not null,
  device        text not null,
  depth         integer not null,
  status        text not null default 'pending',
  task_id       text,
  post_attempted_at timestamptz,
  market_verified boolean not null default false,
  position      integer,
  result_url    text,
  check_url     text,
  observed_at   timestamptz,
  created_at    timestamptz not null default now(),
  primary key (workspace_id, tag)
);

alter table seo_rank_intents add column if not exists post_attempted_at timestamptz;
alter table seo_rank_intents
  add column if not exists market_verified boolean not null default false;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_rank_intents_status_check') then
    alter table seo_rank_intents add constraint seo_rank_intents_status_check
      check (status in ('pending', 'posted', 'ranked', 'not_seen', 'missing'));
  end if;
end $$;

create index if not exists idx_seo_rank_intents_ws_date
  on seo_rank_intents (workspace_id, run_date);

alter table seo_rank_targets enable row level security;
alter table seo_rank_intents enable row level security;
