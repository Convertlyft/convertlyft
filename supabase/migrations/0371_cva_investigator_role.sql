do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cva_investigator') then
    create role cva_investigator login bypassrls;
  end if;
end $$;

alter role cva_investigator with login bypassrls nocreatedb nocreaterole noinherit connection limit 2;
alter role cva_investigator set default_transaction_read_only = on;
alter role cva_investigator set statement_timeout = '5s';
alter role cva_investigator set idle_in_transaction_session_timeout = '30s';

grant usage on schema public to cva_investigator;

grant select on public.ops_alert_incidents, public.ops_alert_fires, public.ops_alert_error_counts,
  public.job_runs, public.platform_errors, public.rollup_state to cva_investigator;

grant select (created_at, workspace_id, vendor, endpoint, feature, model, status, input_tokens, output_tokens, cost_usd, cost_source)
  on public.vendor_calls to cva_investigator;
grant select (sent_at, lane, workspace_id, status, error, last_event_at) on public.email_log to cva_investigator;
grant select (at, reason, path) on public.admin_refusals to cva_investigator;
grant select (at, workspace_id, surface, operation, status, duration_ms) on public.api_audit to cva_investigator;
grant select (id, workspace_id, status, suggestions_status, reason, updated_at) on public.seo_briefs to cva_investigator;
grant select (workspace_id, event_key, received_at) on public.events_v2 to cva_investigator;
