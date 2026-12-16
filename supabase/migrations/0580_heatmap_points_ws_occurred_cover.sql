do $$
declare
  valid boolean;
begin
  select i.indisvalid into valid from pg_index i where i.indexrelid = to_regclass('public.idx_heatmap_points_ws_occurred_cover');
  if valid then
    return;
  end if;
  if exists (select 1 from public.heatmap_points limit 1) then
    raise exception '0580: heatmap_points has rows and idx_heatmap_points_ws_occurred_cover is %; build it by hand inside 02-04 UTC (header runbook), never by a plain build on a live table',
      case when valid is null then 'missing' else 'not valid yet' end;
  end if;
  if valid is not null then
    drop index public.idx_heatmap_points_ws_occurred_cover;
  end if;
  create index idx_heatmap_points_ws_occurred_cover on public.heatmap_points
    using btree (workspace_id, occurred_at) include (path, device, target_fixed, received_at);
end $$;
