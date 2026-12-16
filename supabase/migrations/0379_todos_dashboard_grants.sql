set lock_timeout = '3s';
set statement_timeout = '30s';
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.todos, public.todo_sources, public.todo_source_checks to cvl_dashboard;
  end if;
end $$;
