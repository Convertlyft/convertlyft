create table if not exists queued_actions (
  id            uuid not null primary key default gen_random_uuid(),
  workspace_id  uuid not null references workspaces (id) on delete cascade,

  action        text not null,

  args          jsonb not null default '{}'::jsonb,

  status        text not null default 'queued',
  summary       text,
  executed_at   timestamptz,
  outcome       text,

  created_at    timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'queued_actions_status_check') then
    alter table queued_actions add constraint queued_actions_status_check
      check (status in ('queued', 'done', 'failed', 'cancelled'));
  end if;
end $$;

create index if not exists idx_queued_actions_ws_status
  on queued_actions (workspace_id, status, created_at desc);

comment on table queued_actions is
  'Outward-facing work Ask has queued for the owner to run. Records intent, never a credential — see docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md D3 and §4.4.';
comment on column queued_actions.action is
  'A name off the fixed menu. The model chooses which; the server owns what it does.';

alter table queued_actions enable row level security;
