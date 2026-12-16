create table event_ids (
  workspace_id uuid not null,
  event_id     uuid not null,
  primary key (workspace_id, event_id)
);

alter table event_ids enable row level security;

insert into event_ids (workspace_id, event_id)
  select workspace_id, event_id from events_v2
  on conflict do nothing;

drop table events;
