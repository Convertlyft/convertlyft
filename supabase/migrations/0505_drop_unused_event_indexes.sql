set local lock_timeout = '2s';

do $$
declare
  used text;
begin
  select string_agg(s.indexrelname || ' at ' || s.last_idx_scan, ', ') into used
    from pg_stat_user_indexes s
   where s.indexrelname like 'events\_v2\_%referring\_path%'
     and s.last_idx_scan > timestamptz '2026-10-14 08:00:00+00'
      or s.indexrelname = 'heatmap_points_signal_idx' and s.last_idx_scan > timestamptz '2026-08-28 00:00:00+00';
  if used is not null then
    raise exception '0505: refusing to drop an index that was read after its gate: %', used;
  end if;
end $$;

drop index if exists public.heatmap_points_signal_idx;
drop index if exists public.idx_events_v2_referring_path;
