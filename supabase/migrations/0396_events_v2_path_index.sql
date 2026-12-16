create index if not exists idx_events_v2_ws_path_received on public.events_v2 using btree (workspace_id, path, received_at);
