create table if not exists ask_conversations (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  title        text not null,
  archived     boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists idx_ask_conversations_ws_recent
  on ask_conversations (workspace_id, archived, updated_at desc);

create table if not exists ask_turns (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references ask_conversations(id) on delete cascade,
  workspace_id    uuid not null references workspaces(id) on delete cascade,
  position        integer not null,
  question        text not null,
  answer          text not null default '',
  status          text not null default 'streaming'
    check (status in ('streaming', 'ready', 'stopped', 'refused', 'truncated', 'failed')),
  mode            text not null default 'model' check (mode in ('model', 'router')),
  citations       jsonb not null default '[]'::jsonb,
  tools_used      text[] not null default '{}',
  refusal         text,
  cost_usd        numeric(12, 6),
  first_token_ms  integer,
  created_at      timestamptz not null default now()
);

create index if not exists idx_ask_turns_thread on ask_turns (conversation_id, position);
create index if not exists idx_ask_turns_ws_day on ask_turns (workspace_id, created_at);

alter table ask_conversations enable row level security;
alter table ask_turns         enable row level security;

do $$
begin
  revoke all on ask_conversations, ask_turns from anon, authenticated;
exception when undefined_object then
  null;
end $$;
