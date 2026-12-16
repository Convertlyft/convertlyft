set lock_timeout = '3s';
set statement_timeout = '60s';

alter table todos add column if not exists grp text;
alter table todos add column if not exists technical boolean not null default false;
alter table todos add column if not exists place smallint not null default 99;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'todos_grp_check' and conrelid = 'public.todos'::regclass) then
    alter table todos add constraint todos_grp_check check (grp is null or grp in ('lost', 'broken', 'google', 'setup', 'good'));
  end if;
end $$;
