create table if not exists operator_reports (
  id           uuid not null primary key default gen_random_uuid(),
  run_id       uuid not null references operator_runs (id) on delete cascade,
  workspace_id uuid not null references workspaces (id) on delete cascade,
  body_md      text not null,
  payload      jsonb not null,
  created_at   timestamptz not null default now(),
  unique (run_id)
);

alter table operator_reports enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'operator_reports'
      and policyname = 'members read own operator reports'
  ) then
    create policy "members read own operator reports"
      on operator_reports for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;
