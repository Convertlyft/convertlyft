do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    create role cvl_dashboard login bypassrls;
  end if;
end $$;

alter role cvl_dashboard with login bypassrls;
alter role cvl_dashboard set statement_timeout = '8s';
alter role cvl_dashboard set idle_in_transaction_session_timeout = '60s';

create schema if not exists dashboard;
revoke all on schema dashboard from public;

create or replace function dashboard.auth_users()
returns table (id uuid, email text, email_confirmed_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select u.id, u.email::text, u.email_confirmed_at from auth.users u
$$;

revoke all on function dashboard.auth_users() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function dashboard.auth_users() from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function dashboard.auth_users() from service_role';
  end if;
end $$;

grant usage on schema dashboard to cvl_dashboard;
grant execute on function dashboard.auth_users() to cvl_dashboard;

do $$
declare
  t text;
  kind char;
  s regclass;
  rels text[] := array[
    'agent_memory', 'alert_checks', 'alert_notifications', 'alert_rules', 'api_quota', 'api_receipts',
    'api_tokens', 'app_open_days', 'ask_conversations', 'ask_feed_approvals', 'ask_pins', 'ask_projects',
    'ask_turns', 'board_items', 'brief_access', 'change_markers', 'connection_usage', 'connections', 'content_drafts',
    'credit_ledger', 'destination_deliveries', 'destinations', 'device_marks', 'digest_email_log', 'digests',
    'error_backfill_runs', 'error_owner_predictions', 'error_owner_rules', 'error_owner_signatures',
    'event_mappings', 'events_v2', 'fix_ledger', 'funnel_steps', 'funnels', 'gsc_capture_coverage',
    'gsc_page_day', 'heatmap_points', 'insight_rule_stats', 'insight_runs', 'insights', 'invites',
    'issue_activity', 'issue_groups', 'job_runs', 'operator_runs', 'proposal_blocks', 'proposals',
    'queued_actions', 'releases', 'replay_chunks', 'replay_recordings', 'rollup_daily_events',
    'rollup_daily_paths', 'rollup_daily_stage_visitors', 'schema_migrations', 'screenshots',
    'seo_ai_mention_pulls', 'seo_ai_mentions', 'seo_audit_runs', 'seo_backlink_snapshots',
    'seo_competitor_sightings', 'seo_competitors', 'seo_keyword_discoveries', 'seo_keyword_discovery_pulls',
    'seo_keyword_research', 'seo_link_gap_pulls', 'seo_link_gaps', 'seo_rank_intents', 'seo_rank_targets',
    'seo_site_access', 'session_paths', 'sessions', 'share_links', 'source_maps', 'stages', 'stripe_events',
    'swap_experiments', 'swaps', 'telegram_link_codes', 'telegram_links', 'tenant_schedules', 'visitors',
    'waitlist', 'watch_trips', 'workspace_members', 'workspace_stats', 'workspaces'
  ];
begin
  perform set_config('lock_timeout', '5s', true);
  execute 'revoke all on all tables in schema public from cvl_dashboard';
  execute 'revoke all on all sequences in schema public from cvl_dashboard';

  foreach t in array rels loop
    select c.relkind into kind
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname = t;
    if kind is null then
      continue;
    elsif kind in ('r', 'p') then
      execute format('grant select, insert, update, delete on table public.%I to cvl_dashboard', t);
    else
      execute format('grant select on table public.%I to cvl_dashboard', t);
    end if;
    for s in
      select d.objid::regclass
        from pg_depend d
        join pg_class seq on seq.oid = d.objid and seq.relkind = 'S'
       where d.classid = 'pg_class'::regclass and d.refclassid = 'pg_class'::regclass
         and d.refobjid = format('public.%I', t)::regclass and d.deptype in ('a', 'i')
    loop
      execute format('grant usage, select on sequence %s to cvl_dashboard', s);
    end loop;
  end loop;
end $$;

comment on role cvl_dashboard is
  'The dashboard pools (stats service, connect-server) — 0211. statement_timeout 8s; exactly the public relations that code names; auth.users only through dashboard.auth_users(). Password set out of band.';
