create table if not exists swap_experiments (
  id              uuid not null primary key default gen_random_uuid(),
  workspace_id    uuid not null references workspaces (id) on delete cascade,
  name            text not null,
  status          text not null default 'draft',

  goal_event_key  text,
  goal_path       text,

  arms_split      integer[] not null default '{50,50}',

  unit            text not null default 'visitor',

  underpowered    boolean not null default false,

  started_at      timestamptz,
  stopped_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'swap_experiments_status_check') then
    alter table swap_experiments add constraint swap_experiments_status_check
      check (status in ('draft', 'running', 'stopped'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'swap_experiments_unit_check') then
    alter table swap_experiments add constraint swap_experiments_unit_check
      check (unit in ('visitor'));
  end if;
end $$;

create index if not exists idx_swap_experiments_ws
  on swap_experiments (workspace_id, created_at desc);

comment on table swap_experiments is
  'One swap experiment. A plain swap is a one-arm experiment with no control and no row here — see docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md D12.';
comment on column swap_experiments.arms_split is
  'Traffic per arm, control first, summing to 100. Two arms is the default; more splits traffic that most sites do not have.';
comment on column swap_experiments.underpowered is
  'The owner started this past the power pre-flight. Its panel shows counts and never a result.';

alter table swap_experiments enable row level security;

alter table swaps add column if not exists experiment_id uuid references swap_experiments (id) on delete set null;
alter table swaps add column if not exists arm text;
alter table swaps add column if not exists is_control boolean not null default false;

comment on column swaps.experiment_id is
  'The experiment this arm belongs to. NULL = a plain swap, which is a one-arm experiment at 100% with no control.';
comment on column swaps.arm is
  'control, v1, v2 — the arm this row IS. NULL on a plain swap.';
comment on column swaps.is_control is
  'This row is the control: the tag must evaluate the audience and the selector for it and then change NOTHING, so both arms are counted by the same test (design D6). Without it the control has no denominator and the experiment measures page composition rather than copy.';

create index if not exists idx_swaps_experiment
  on swaps (experiment_id) where experiment_id is not null;
