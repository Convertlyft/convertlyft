create index if not exists rollup_hour_value_seek on public.rollup_hour using btree (workspace_id, grain, k1, k2, hour) include (k3, n)
  where grain in ('vital_value', 'engaged_value');
