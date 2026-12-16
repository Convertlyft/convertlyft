alter table agent_memory add column if not exists author text not null default 'ask';

do $$
begin
  alter table agent_memory add constraint agent_memory_author_check
    check (author in ('owner', 'ask'));
exception when duplicate_object then
  null;
end $$;

comment on column agent_memory.author is
  'Who wrote this note (D14): owner | ask. Set by the SERVER from the route, '
  'never from a request body. Only owner rows enter the model brief as '
  'instructions; ask rows keep reaching a turn through cvl_recall as before.';

create index if not exists idx_agent_memory_owner
  on agent_memory (workspace_id, created_at desc)
  where author = 'owner';
