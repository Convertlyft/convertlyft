alter table events_v2 add column referring_path text;

create index idx_events_v2_referring_path on events_v2 (workspace_id, referring_path, received_at desc);
