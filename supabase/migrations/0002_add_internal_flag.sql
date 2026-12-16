alter table events
  add column is_internal boolean not null default false;

create index idx_events_funnel_stage
  on events (funnel_id, stage_id)
  where stage_id is not null;
