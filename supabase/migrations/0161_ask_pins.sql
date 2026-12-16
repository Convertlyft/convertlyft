create table if not exists ask_pins (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references workspaces(id) on delete cascade,
  project_id      uuid,
  prompt          text not null check (length(btrim(prompt)) > 0),
  page            text,
  range_key       text,
  conversation_id uuid not null references ask_conversations(id) on delete cascade,
  last_turn_id    uuid references ask_turns(id) on delete set null,
  last_run_at     timestamptz,
  run_started_at  timestamptz,
  created_at      timestamptz not null default now()
);

create index if not exists idx_ask_pins_ws on ask_pins (workspace_id, created_at desc);

alter table ask_conversations add column if not exists is_pin boolean not null default false;

comment on column ask_conversations.is_pin is
  'This thread belongs to a pin (D6). Never listed in history or "Jump back in": '
  'its turns are re-runs, not a conversation the owner had.';

alter table ask_pins enable row level security;

do $$
begin
  revoke all on ask_pins from anon, authenticated;
exception when undefined_object then
  null;
end $$;
