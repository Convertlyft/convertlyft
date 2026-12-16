create table if not exists replay_picks (
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  day            date not null,
  rank           smallint not null check (rank between 1 and 3),
  session_id     text not null,
  score          real not null,
  payload        jsonb not null,
  reason         text not null,
  summary        text,
  summary_model  text,
  summary_held   text,
  created_at     timestamptz not null default now(),
  primary key (workspace_id, day, rank)
);

alter table replay_picks enable row level security;

do $$
begin
  revoke all on replay_picks from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on replay_picks from cvl_dashboard;
    grant select on replay_picks to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    revoke all on replay_picks from cvl_local_ro;
    grant select, insert, update, delete on replay_picks to cvl_local_ro;
  end if;
end $$;
