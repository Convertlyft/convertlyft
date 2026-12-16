set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table ask_turns add column if not exists client_turn_id text;
alter table ask_turns add column if not exists page text;
alter table ask_turns add column if not exists run_state text
  check (run_state is null or run_state in ('queued', 'running', 'done', 'failed', 'cancelled'));
alter table ask_turns add column if not exists run_error text;

comment on column ask_turns.client_turn_id is
  'CVL-644: the id the client minted for this question (runner turns only). NULL = a turn The Chat wrote.';
comment on column ask_turns.page is
  'CVL-644: the dashboard page the question was asked on (runner turns only).';
comment on column ask_turns.run_state is
  'CVL-644: queued | running | done | failed | cancelled. NULL = not a runner turn. status is kept in step.';
comment on column ask_turns.run_error is
  'CVL-644: why a final runner turn did not end done (limit, refused, budget, access_revoked, failed). NULL otherwise.';

create table if not exists ask_steps (
  id            uuid primary key default gen_random_uuid(),
  turn_id       uuid not null references ask_turns (id) on delete cascade,
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  step_no       integer not null check (step_no >= 1),
  kind          text not null,
  status        text not null default 'queued'
    check (status in ('queued', 'running', 'done', 'failed', 'cancelled')),
  priority      smallint not null default 0,
  run_after     timestamptz not null default now(),
  attempt       integer not null default 0,
  lease_owner   text,
  lease_until   timestamptz,
  input         jsonb not null default '{}'::jsonb,
  output        jsonb,
  visible       jsonb,
  outcome       text,
  created_at    timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz,
  constraint ask_steps_turn_step unique (turn_id, step_no)
);

create index if not exists ask_steps_queued on ask_steps (priority, created_at) where status = 'queued';

alter table ask_steps enable row level security;

do $$
begin
  revoke all on ask_steps from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on ask_steps from cvl_dashboard;
    grant select (turn_id, step_no, kind, status, visible, created_at, finished_at),
          insert (turn_id, workspace_id, step_no, kind, priority, input),
          update (status, finished_at)
      on ask_steps to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on ask_steps from service_role;
    revoke all on ask_turns from service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on ask_steps from cvl_cron;
    revoke all on ask_turns from cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on ask_steps from cvl_eraser;
    grant select (workspace_id), delete on ask_steps to cvl_eraser;
  end if;
end $$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_ask_worker') then
    create role cvl_ask_worker login bypassrls connection limit 4;
  end if;
end $$;

alter role cvl_ask_worker with login bypassrls connection limit 4;
alter role cvl_ask_worker set statement_timeout = '8s';
alter role cvl_ask_worker set idle_in_transaction_session_timeout = '15s';

revoke all on all tables in schema public from cvl_ask_worker;
revoke all on all sequences in schema public from cvl_ask_worker;
revoke all on all functions in schema public from cvl_ask_worker;
grant usage on schema public to cvl_ask_worker;

grant select (id, turn_id, workspace_id, step_no, kind, status, priority, run_after, attempt, lease_owner, created_at, input),
      insert (turn_id, workspace_id, step_no, kind, priority, input),
      update (status, lease_owner, lease_until, attempt, started_at, outcome, visible, output, finished_at)
  on ask_steps to cvl_ask_worker;
grant select (id, run_state), update (run_state, status, run_error) on ask_turns to cvl_ask_worker;

comment on role cvl_ask_worker is
  'ask-worker (Railway), 0529 / CVL-644. By column: ask_steps select/insert/update of the runner columns (reads input, never output, visible or outcome); ask_turns select (id, run_state), update (run_state, status, run_error). Nothing else. Connection limit 4, statement_timeout 8s, idle_in_transaction_session_timeout 15s. Password set out of band by the Orchestrator.';
