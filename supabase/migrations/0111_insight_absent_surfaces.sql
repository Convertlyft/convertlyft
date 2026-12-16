alter table insight_runs
  add column if not exists absent_surfaces text[] not null default '{}';

comment on column insight_runs.absent_surfaces is
  'Surfaces whose rules fired only laneState=absent candidates this run: the engine had no substrate for them. Read by the insights card so an unmeasured page never renders as a clean one.';
