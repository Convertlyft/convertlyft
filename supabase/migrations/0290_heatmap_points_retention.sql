do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant delete on table public.heatmap_points to cvl_local_ro;
  end if;
end $$;

comment on table public.heatmap_points is
  'Pointer movement samples (heatmap lane). Kept 90 days: scripts/replay-sweep.ts deletes older rows (0290).';
