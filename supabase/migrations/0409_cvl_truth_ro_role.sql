do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_truth_ro') then
    create role cvl_truth_ro login bypassrls;
  end if;
end $$;

alter role cvl_truth_ro with login bypassrls;
alter role cvl_truth_ro set default_transaction_read_only = on;
alter role cvl_truth_ro set statement_timeout = '8s';
alter role cvl_truth_ro set idle_in_transaction_session_timeout = '60s';

revoke all on all tables in schema public from cvl_truth_ro;
revoke all on all sequences in schema public from cvl_truth_ro;
revoke all on all functions in schema public from cvl_truth_ro;
grant usage on schema public to cvl_truth_ro;

grant select on table
  public.sessions,
  public.replay_recordings,
  public.insights,
  public.insight_runs,
  public.todos,
  public.rollup_hour,
  public.rollup_state,
  public.heatmap_site_day
to cvl_truth_ro;
grant select (id, name, site_url, report_timezone, created_at) on table public.workspaces to cvl_truth_ro;

comment on role cvl_truth_ro is
  'The truth helper (scripts/qa/truth.mjs, ops-vps only) — 0409. SELECT on sessions, replay_recordings, insights, insight_runs, todos, rollup_hour, rollup_state, heatmap_site_day; workspaces (id, name, site_url, report_timezone, created_at). Read-only by role setting, 8 s statement timeout, no events_v2. Password set out of band.';
