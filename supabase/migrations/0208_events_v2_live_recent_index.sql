do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_partman') then
    if not coalesce((select x.indisvalid
                       from pg_index x
                       join pg_class i on i.oid = x.indexrelid
                       join pg_namespace n on n.oid = i.relnamespace
                      where n.nspname = 'public' and i.relname = 'idx_events_v2_live_recent'), false) then
      raise exception '0208: idx_events_v2_live_recent is missing or not valid yet. Build it with the out-of-band procedure in this file''s header (one statement per call), then apply this file.';
    end if;
    return;
  end if;
  create index if not exists idx_events_v2_live_recent
    on events_v2 (workspace_id, occurred_at desc) where not is_internal and event_key <> 'bot_filtered';
end $$;
