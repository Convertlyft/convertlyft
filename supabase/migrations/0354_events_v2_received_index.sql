create index if not exists idx_events_v2_received_ws on public.events_v2 using btree (received_at, workspace_id);
