do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_partman') then
    if not coalesce((select x.indisvalid
                       from pg_index x
                       join pg_class i on i.oid = x.indexrelid
                       join pg_namespace n on n.oid = i.relnamespace
                      where n.nspname = 'public' and i.relname = 'idx_heatmap_points_received_brin'), false) then
      raise exception '0213: idx_heatmap_points_received_brin is missing or not valid yet. Build it with the out-of-band statement in this file''s header, then apply this file.';
    end if;
    return;
  end if;
  create index if not exists idx_heatmap_points_received_brin
    on heatmap_points using brin (received_at);
end $$;
