create table if not exists operator_runs (
  id             uuid not null primary key default gen_random_uuid(),
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  run_type       text not null,
  run_date       date not null,
  status         text not null default 'scheduled',
  attempt        int  not null default 0,
  cost_usd       numeric(12, 6) not null default 0,
  error          text,
  claimed_at     timestamptz,
  finished_at    timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (workspace_id, run_type, run_date)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'operator_runs_status_check') then
    alter table operator_runs add constraint operator_runs_status_check
      check (status in ('scheduled', 'running', 'published', 'failed_fidelity',
                        'failed', 'halted_budget', 'aborted_script', 'missed'));
  end if;
end $$;

create table if not exists tenant_schedules (
  id            uuid not null primary key default gen_random_uuid(),
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  run_type      text not null,
  window_open   time not null,
  iana_timezone text not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (workspace_id, run_type)
);

alter table operator_runs    enable row level security;
alter table tenant_schedules enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'operator_runs'
      and policyname = 'members read own operator runs'
  ) then
    create policy "members read own operator runs"
      on operator_runs for select
      using (is_workspace_member(workspace_id));
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'tenant_schedules'
      and policyname = 'members read own tenant schedules'
  ) then
    create policy "members read own tenant schedules"
      on tenant_schedules for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;
