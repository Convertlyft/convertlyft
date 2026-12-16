create table if not exists proposals (
  id               uuid not null primary key default gen_random_uuid(),
  workspace_id     uuid not null references workspaces (id) on delete cascade,
  run_id           uuid references operator_runs (id) on delete set null,
  fix_identity     text not null,
  status           text not null default 'queued_for_approval',
  title            text not null,
  detail           jsonb not null default '{}'::jsonb,
  baseline         jsonb,
  revert_plan      jsonb,
  apply_result     jsonb,
  revert_result    jsonb,
  idempotency_key  text,
  owner_note       text,
  vendor_error     text,
  superseded_by    uuid references proposals (id) on delete set null,
  state_entered_at timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'proposals_status_check') then
    alter table proposals add constraint proposals_status_check
      check (status in ('queued_for_approval', 'approved', 'applying', 'applied',
                        'apply_failed', 'rejected', 'superseded',
                        'reverting', 'reverted', 'revert_failed'));
  end if;
end $$;

create unique index if not exists proposals_one_queued_per_identity
  on proposals (workspace_id, fix_identity)
  where status = 'queued_for_approval';

create index if not exists proposals_workspace_status
  on proposals (workspace_id, status);

create index if not exists proposals_in_flight
  on proposals (state_entered_at)
  where status in ('applying', 'reverting');

create table if not exists fix_ledger (
  id           uuid not null primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  seq          bigint not null,
  proposal_id  uuid references proposals (id) on delete set null,
  kind         text not null,
  entry        text not null,
  prev_hash    text not null,
  hash         text not null,
  created_at   timestamptz not null default now(),
  unique (workspace_id, seq)
);

create or replace function fix_ledger_append_only() returns trigger
language plpgsql as $$
begin
  raise exception 'fix_ledger is append-only (attempted %)', tg_op;
end $$;

drop trigger if exists fix_ledger_no_mutate on fix_ledger;
create trigger fix_ledger_no_mutate
  before update or delete on fix_ledger
  for each row execute function fix_ledger_append_only();

alter table proposals  enable row level security;
alter table fix_ledger enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'proposals'
      and policyname = 'members read own proposals'
  ) then
    create policy "members read own proposals"
      on proposals for select
      using (is_workspace_member(workspace_id));
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'fix_ledger'
      and policyname = 'members read own fix ledger'
  ) then
    create policy "members read own fix ledger"
      on fix_ledger for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;
