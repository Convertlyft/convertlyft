create table if not exists agent_memory (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,

  kind         text not null check (kind in ('finding', 'decision', 'preference', 'question')),
  statement    text not null check (length(btrim(statement)) > 0),

  receipt_id   uuid,
  constraint agent_memory_finding_needs_receipt
    check (kind <> 'finding' or receipt_id is not null),

  window_from  timestamptz,
  window_to    timestamptz,
  constraint agent_memory_finding_needs_window
    check (kind <> 'finding' or window_to is not null),

  created_at   timestamptz not null default now()
);

create index if not exists agent_memory_workspace_created_idx
  on agent_memory (workspace_id, created_at desc);

alter table agent_memory enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on agent_memory from anon, authenticated;
  end if;
end $$;
