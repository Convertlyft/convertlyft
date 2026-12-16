alter table ask_turns add column if not exists entry text;

do $$
begin
  alter table ask_turns add constraint ask_turns_entry_check
    check (entry in ('nav', 'home', 'feed', 'pane', 'pin', 'project', 'mcp'));
exception when duplicate_object then
  null;
end $$;

comment on column ask_turns.entry is
  'Where this question started (D13a): nav | home | feed | pane | pin | project | mcp. '
  'NULL means only that the turn was saved before recording began.';

create table if not exists app_open_days (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  day          date not null,
  created_at   timestamptz not null default now(),
  primary key (workspace_id, day)
);

create table if not exists ask_feed_approvals (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  card         text not null
    check (card ~ '^(insight|trip):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  action       text not null,
  created_at   timestamptz not null default now()
);

create index if not exists idx_ask_feed_approvals_ws
  on ask_feed_approvals (workspace_id, created_at desc);

alter table app_open_days       enable row level security;
alter table ask_feed_approvals  enable row level security;

do $$
begin
  revoke all on app_open_days, ask_feed_approvals from anon, authenticated;
exception when undefined_object then
  null;
end $$;
