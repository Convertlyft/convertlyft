create table events_v2 (
  id            uuid not null default gen_random_uuid(),
  workspace_id  uuid not null,
  event_id      uuid not null,
  event_key     text not null,
  visitor_id    uuid not null,
  session_id    text,
  funnel_id     uuid,
  stage_id      uuid,
  path          text,
  occurred_at   timestamptz not null,
  received_at   timestamptz not null,
  utm_source    text,
  utm_medium    text,
  utm_campaign  text,
  channel_type  text,
  device_type   text,
  country       text,
  is_internal   boolean not null default false,
  properties    jsonb not null default '{}',
  primary key (workspace_id, event_id, received_at)
) partition by range (received_at);

create table events_v2_default partition of events_v2 default;

create index idx_events_v2_brin on events_v2 using brin (received_at);
create index idx_events_v2_ws_key_time on events_v2 (workspace_id, event_key, received_at desc);

alter table events_v2 enable row level security;
create policy "members read own events_v2"
  on events_v2 for select
  using (is_workspace_member(workspace_id));
