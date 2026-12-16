do $$
declare
  r record;
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    return;
  end if;

  alter default privileges for role postgres in schema public revoke all on tables from cvl_local_ro;
  alter default privileges for role postgres in schema public revoke all on sequences from cvl_local_ro;
  alter default privileges for role postgres in schema public revoke all on functions from cvl_local_ro;

  revoke all on all tables in schema public from cvl_local_ro;
  revoke all on all sequences in schema public from cvl_local_ro;
  revoke all on all functions in schema public from cvl_local_ro;
  revoke execute on function public.seo_site_login_reveal(uuid) from cvl_local_ro;
  revoke execute on function public.seo_site_login_put(uuid, text, text, text, text[], text) from cvl_local_ro;
  revoke execute on function public.seo_site_login_clear(uuid) from cvl_local_ro;
  revoke execute on function public.seo_site_access_forget_secret() from cvl_local_ro;
  revoke execute on function public.is_internal_account(uuid) from cvl_local_ro;

  for r in
    select distinct c.oid::regclass as rel
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      cross join lateral aclexplode(c.relacl) a
     where n.nspname = 'auth'
       and a.grantee = (select oid from pg_roles where rolname = 'cvl_local_ro')
       and a.grantor = (select oid from pg_roles where rolname = current_user)
  loop
    execute format('revoke all on table %s from cvl_local_ro', r.rel);
  end loop;

  grant select on table
    public.connections, public.destinations, public.digest_email_prefs,
    public.error_owner_rules, public.error_owner_signatures, public.event_mappings,
    public.events_v2, public.fix_ledger, public.funnel_steps, public.funnels,
    public.heatmap_points, public.proposals, public.rollup_daily_events,
    public.rollup_daily_paths, public.rollup_daily_stage_visitors, public.seo_rank_targets,
    public.sessions, public.stages, public.telegram_links, public.tenant_schedules,
    public.waitlist, public.workspace_members, public.workspaces
    to cvl_local_ro;
  grant update (snippet_confirmed_at, updated_at) on table public.connections to cvl_local_ro;
  grant update (last_attempt_at) on table public.destinations to cvl_local_ro;
  grant select (expires_at), delete on table public.device_codes to cvl_local_ro;
  grant select (occurred_at), delete on table public.replay_chunks to cvl_local_ro;
  grant select (last_at), delete on table public.replay_recordings to cvl_local_ro;
  grant insert on table
    public.error_owner_predictions, public.job_runs, public.seo_ai_mentions
    to cvl_local_ro;
  grant select, insert on table
    public.change_markers, public.connection_usage, public.destination_deliveries,
    public.gsc_url_inspections, public.seo_ai_mention_pulls
    to cvl_local_ro;
  grant select, update on table public.issue_groups, public.seo_audit_runs to cvl_local_ro;
  grant select, delete on table public.api_quota to cvl_local_ro;
  grant select, insert, update on table
    public.alert_notifications, public.alert_rules, public.digest_email_log, public.digests,
    public.gsc_capture_coverage, public.gsc_page_day, public.insight_rule_stats,
    public.insight_runs, public.insights, public.issue_activity, public.operator_reports,
    public.seo_backlink_snapshots, public.seo_competitor_sightings, public.seo_competitors,
    public.seo_link_gap_pulls, public.seo_rank_intents, public.watch_trips
    to cvl_local_ro;
  grant select, insert, update, delete on table
    public.alert_checks, public.operator_runs, public.screenshots, public.seo_link_gaps
    to cvl_local_ro;

  grant usage on sequence public.job_runs_id_seq to cvl_local_ro;

  grant execute on function public.digest_recipient_emails(uuid) to cvl_local_ro;
end $$;
