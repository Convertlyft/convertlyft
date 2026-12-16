create table if not exists replay_blobs (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  hash         text not null,
  bytes        integer not null,
  created_at   timestamptz not null default now(),
  last_ref_at  timestamptz not null,
  primary key (workspace_id, hash)
);
create index if not exists replay_blobs_last_ref_idx on replay_blobs (last_ref_at);
alter table replay_blobs enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table replay_blobs from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on table replay_blobs from cvl_cron;
  end if;
end $$;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on replay_blobs from cvl_eraser;
    grant select (workspace_id), delete on replay_blobs to cvl_eraser;
  end if;
end $$;
