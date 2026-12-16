create table if not exists api_receipts (
  id           uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  scopes       text[] not null,
  operation    text not null,
  query        jsonb not null,
  figures      jsonb not null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null
);

create index if not exists api_receipts_workspace_created_idx
  on api_receipts (workspace_id, created_at desc);

alter table api_receipts enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on api_receipts from anon, authenticated;
  end if;
end $$;
