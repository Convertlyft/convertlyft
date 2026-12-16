set local lock_timeout = '3s';
set local statement_timeout = '30s';

grant select (lease_until) on ask_steps to cvl_ask_worker;

create unique index if not exists ask_turns_client_turn_id_uq
  on ask_turns (workspace_id, client_turn_id) where client_turn_id is not null;

create index if not exists ask_steps_running_lease on ask_steps (lease_until) where status = 'running';

create table if not exists ask_step_writes (
  turn_id       uuid not null references ask_turns (id) on delete cascade,
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  step_no       integer not null check (step_no >= 1),
  call_no       integer not null check (call_no >= 1),
  tool          text not null,
  attempt       integer not null check (attempt >= 1),
  sent_at       timestamptz not null default now(),
  primary key (turn_id, step_no, call_no)
);

comment on table ask_step_writes is
  'CVL-645: the idempotency key of every write an Ask step sends, inserted by ask-worker before the write leaves. An attempt that finds its key already here does not send it again. attempt = the attempt that first sent it.';

alter table ask_step_writes enable row level security;

do $$
declare
  who text;
begin
  foreach who in array array['anon', 'authenticated', 'service_role', 'cvl_dashboard', 'cvl_cron'] loop
    if exists (select 1 from pg_roles where rolname = who) then
      execute format('revoke all on ask_step_writes from %I', who);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'cvl_ask_worker') then
    grant select (turn_id, step_no, call_no, tool, attempt),
          insert (turn_id, workspace_id, step_no, call_no, tool, attempt)
      on ask_step_writes to cvl_ask_worker;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on ask_step_writes to cvl_eraser;
  end if;
end $$;
