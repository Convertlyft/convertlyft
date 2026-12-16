do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_partman') then
    return;
  end if;
  create index if not exists idx_events_v2_ws_session
    on events_v2 (workspace_id, session_id);
end $$;
