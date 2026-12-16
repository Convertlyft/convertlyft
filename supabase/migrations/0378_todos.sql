create table if not exists todos (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references workspaces (id) on delete cascade,
  problem_key       text not null check (problem_key <> '' and length(problem_key) <= 400),
  area              text not null,
  tag               text not null default 'fix' check (tag in ('fix', 'grow', 'good')),
  title             text,
  status            text not null default 'to_do'
                    check (status in ('to_do', 'later', 'not_a_problem', 'fix_claimed', 'confirmed_fixed', 'came_back', 'gone')),
  rank              numeric not null default 0,
  snooze_until      timestamptz,
  claimed_at        timestamptz,
  claim_note        text,
  verified_at       timestamptz,
  verify_note       text,
  first_seen_at     timestamptz not null default now(),
  last_seen_at      timestamptz,
  last_checked_at   timestamptz,
  status_changed_at timestamptz not null default now(),
  unique (workspace_id, problem_key)
);
create index if not exists idx_todos_ws_status on todos (workspace_id, status);
alter table todos enable row level security;

create table if not exists todo_sources (
  todo_id      uuid not null references todos (id) on delete cascade,
  engine       text not null,
  ref          text not null,
  run_id       uuid not null,
  last_seen_at timestamptz not null default now(),
  primary key (todo_id, engine)
);
create index if not exists idx_todo_sources_engine on todo_sources (engine, run_id);
alter table todo_sources enable row level security;

create table if not exists todo_source_checks (
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  source         text not null,
  last_ok_at     timestamptz,
  last_failed_at timestamptz,
  primary key (workspace_id, source)
);
alter table todo_source_checks enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table todos, todo_sources, todo_source_checks from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert, update on table public.todos, public.todo_sources, public.todo_source_checks to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.todos, public.todo_source_checks to cvl_eraser;
  end if;
end $$;

insert into todos (workspace_id, problem_key, area, tag, title, status)
select workspace_id, 'insight:' || stable_key, surface,
       case severity when 'win' then 'good' when 'info' then 'grow' else 'fix' end, title, 'not_a_problem'
  from insights where status = 'ignored'
on conflict (workspace_id, problem_key) do nothing;

insert into todos (workspace_id, problem_key, area, title, status)
select distinct on (workspace_id, regexp_replace(trip_key, '^[^:]+:', ''))
       workspace_id, 'watch:' || regexp_replace(trip_key, '^[^:]+:', ''), 'urgent', what, 'not_a_problem'
  from watch_trips where dismissed_at is not null and cleared_at is null
 order by workspace_id, regexp_replace(trip_key, '^[^:]+:', ''), first_seen_at desc
on conflict (workspace_id, problem_key) do nothing;

insert into todos (workspace_id, problem_key, area, title, status)
select workspace_id, 'seo:' || issue_id, 'seo', issue_id, 'not_a_problem'
  from seo_issue_on_purpose
on conflict (workspace_id, problem_key) do nothing;

insert into todos (workspace_id, problem_key, area, title, status)
select workspace_id, 'board:' || source || ':' || ref, 'tasks', title, 'to_do'
  from board_items where source = 'you' and status <> 'resolved'
on conflict (workspace_id, problem_key) do nothing;
