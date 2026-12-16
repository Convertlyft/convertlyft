do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_partman') then
    if not coalesce((select x.indisvalid
                       from pg_index x
                       join pg_class i on i.oid = x.indexrelid
                       join pg_namespace n on n.oid = i.relnamespace
                      where n.nspname = 'public' and i.relname = 'idx_events_v2_ws_received'), false) then
      raise exception '0304: idx_events_v2_ws_received is missing or not valid yet. Build it with the out-of-band procedure in this file''s header (one statement per call), then apply this file.';
    end if;
    return;
  end if;
  create index if not exists idx_events_v2_ws_received
    on events_v2 (workspace_id, received_at);
end $$;
