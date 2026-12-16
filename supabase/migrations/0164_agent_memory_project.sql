alter table agent_memory add column if not exists project_id uuid
  references ask_projects(id) on delete set null;

comment on column agent_memory.project_id is
  'The project this instruction applies to (D15). NULL is site-wide, which is '
  'where every instruction written before projects existed lives.';

create index if not exists idx_agent_memory_project
  on agent_memory (workspace_id, project_id, created_at desc)
  where author = 'owner';
