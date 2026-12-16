do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_ingest') then
    create role cvl_ingest login bypassrls;
  end if;
end $$;

alter role cvl_ingest with login bypassrls;
alter role cvl_ingest set statement_timeout = '10s';
alter role cvl_ingest set idle_in_transaction_session_timeout = '60s';

revoke all on all tables in schema public from cvl_ingest;
revoke all on all sequences in schema public from cvl_ingest;
revoke create on schema public from cvl_ingest;
grant usage on schema public to cvl_ingest;

grant insert on table public.heatmap_points to cvl_ingest;
grant select (workspace_id, session_id) on table public.heatmap_points to cvl_ingest;
grant insert on table public.heatmap_site_day to cvl_ingest;
grant select (workspace_id, day, points, rate, capped, rate_before, switched_at),
      update (points, rate, capped, rate_before, switched_at) on table public.heatmap_site_day to cvl_ingest;
