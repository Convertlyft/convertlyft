create table if not exists replay_watched (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  session_id   text not null,
  watched_at   timestamptz not null default now(),
  primary key (workspace_id, user_id, session_id)
);

alter table replay_watched enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table replay_watched from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    revoke all on table replay_watched from cvl_local_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on table replay_watched from cvl_dashboard;
    grant select, insert, update, delete on table replay_watched to cvl_dashboard;
  end if;
end $$;

create index if not exists idx_sessions_ws_visitor_started on sessions (workspace_id, visitor_id, started_at);
