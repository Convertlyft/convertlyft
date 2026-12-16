set local lock_timeout = '3s';
set local statement_timeout = '30s';

create table if not exists todo_premarks (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  problem_key  text not null check (problem_key <> '' and length(problem_key) <= 400),
  mark         text not null check (mark = 'fix_claimed'),
  source       text not null check (source = 'free-scan'),
  scan_id      text not null,
  created_at   timestamptz not null default now(),
  primary key (workspace_id, problem_key)
);

create index if not exists todo_premarks_created on todo_premarks (created_at);

alter table todo_premarks enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table todo_premarks from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, delete on table public.todo_premarks to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.todo_premarks to cvl_eraser;
  end if;
end $$;

comment on table todo_premarks is
  'CVL-603: free-scan "Marked fixed by you" ticks carried into the account at claim; syncTodos enters the to-do as fix_claimed and deletes the row; every row is deleted 30 days after it was written.';
