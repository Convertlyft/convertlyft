create table if not exists ask_projects (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name         text not null check (length(btrim(name)) > 0),
  description  text,
  created_at   timestamptz not null default now()
);

create index if not exists idx_ask_projects_ws on ask_projects (workspace_id, created_at desc);

alter table ask_conversations add column if not exists project_id uuid
  references ask_projects(id) on delete set null;

create index if not exists idx_ask_conversations_project
  on ask_conversations (workspace_id, project_id, updated_at desc);

do $$
begin
  alter table ask_pins
    add constraint ask_pins_project_fk
    foreign key (project_id) references ask_projects(id) on delete set null;
exception when duplicate_object then
  null;
end $$;

alter table ask_projects enable row level security;

do $$
begin
  revoke all on ask_projects from anon, authenticated;
exception when undefined_object then
  null;
end $$;
