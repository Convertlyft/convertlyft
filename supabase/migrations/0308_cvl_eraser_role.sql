do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    create role cvl_eraser login bypassrls;
  end if;
end $$;

alter role cvl_eraser with login bypassrls;

create or replace function admin_private.gdpr_user_email(p_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select u.email::text from auth.users u where u.id = p_id
$$;

revoke all on function admin_private.gdpr_user_email(uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function admin_private.gdpr_user_email(uuid) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function admin_private.gdpr_user_email(uuid) from service_role';
  end if;
end $$;

revoke all on all tables in schema public from cvl_eraser;
revoke all on all tables in schema corpus from cvl_eraser;
revoke all on all tables in schema spider from cvl_eraser;
revoke all on all sequences in schema public from cvl_eraser;

grant usage on schema public, corpus, spider, admin_private to cvl_eraser;
grant execute on function admin_private.gdpr_user_email(uuid) to cvl_eraser;

do $$
declare
  me text := current_user;
  had_set boolean := pg_has_role(current_user, 'cvl_admin_redactor', 'SET');
begin
  if not had_set then
    execute format('grant cvl_admin_redactor to %I with set true, inherit false', me);
  end if;
  execute 'set role cvl_admin_redactor';
  execute 'grant execute on function admin_private.admin_audit_redact(uuid, uuid) to cvl_eraser';
  execute format('set role %I', me);
  if not had_set then
    execute format('revoke cvl_admin_redactor from %I', me);
  end if;
end $$;

do $$
declare
  g text[];
begin
  foreach g slice 1 in array array[
    ['corpus.forgotten_workspaces', 'select (workspace_id)'],
    ['corpus.internal_users', 'select (user_id), delete'],
    ['corpus.runs', 'select (workspace_id)'],
    ['public.account_notices', 'select (billing_account_id, created_by, workspace_id), update (created_by), delete'],
    ['public.account_usage_fit', 'select (account_id), delete'],
    ['public.account_usage_month', 'select (account_id), delete'],
    ['public.admin_account_tags', 'select (user_id), delete'],
    ['public.admin_audit', 'select (actor_id, id, redacted_at), insert (action, actor_email, actor_id, after, before, outcome, reason, related_id, target_id, target_type, user_agent)'],
    ['public.admin_cost_daily', 'select (workspace_id)'],
    ['public.admin_entity_registry', 'select (billing_account_id, deleted_at, deleted_reason, entity_id, kind, owner_user_id), update (deleted_at, deleted_reason, label)'],
    ['public.admin_hourly', 'select (workspace_id)'],
    ['public.admin_money_proposals', 'select (billing_account_id, workspace_id)'],
    ['public.admin_pending_actions', 'select (actor_id)'],
    ['public.admin_refusals', 'select (actor_id), update (ip)'],
    ['public.admin_reruns', 'select (actor_id, billing_account_id, workspace_id)'],
    ['public.admin_sessions', 'select (actor_id), update (ip, user_agent)'],
    ['public.admin_users', 'select (created_by, email, revoked_at, role, user_id), update (email)'],
    ['public.admin_workspace_lifetime', 'select (workspace_id)'],
    ['public.admin_workspace_overrides', 'select (workspace_id), delete'],
    ['public.allowance_grants', 'select (billing_account_id, granted_by)'],
    ['public.agent_claim_checks', 'select (workspace_id), delete'],
    ['public.agent_memory', 'select (workspace_id), delete'],
    ['public.alert_checks', 'select (workspace_id), delete'],
    ['public.alert_notifications', 'select (workspace_id), delete'],
    ['public.alert_rules', 'select (user_id, workspace_id), delete'],
    ['public.amend_grants', 'select (actor_id, workspace_id)'],
    ['public.api_audit', 'select (credential, workspace_id), delete'],
    ['public.api_audit_daily', 'select (workspace_id), delete'],
    ['public.api_idempotency_keys', 'select (credential), delete'],
    ['public.api_quota', 'select (credential), delete'],
    ['public.api_receipts', 'select (workspace_id), delete'],
    ['public.api_tokens', 'select (created_by, flagged_by, token_id, workspace_id), update (flagged_by), delete'],
    ['public.api_tool_usage', 'select (workspace_id), delete'],
    ['public.app_open_days', 'select (workspace_id), delete'],
    ['public.ask_conversations', 'select (workspace_id), delete'],
    ['public.ask_feed_approvals', 'select (workspace_id), delete'],
    ['public.ask_pins', 'select (workspace_id), delete'],
    ['public.ask_presses', 'select (workspace_id, member_id, pressed_by), update (member_id, pressed_by), delete'],
    ['public.ask_projects', 'select (workspace_id), delete'],
    ['public.ask_steps', 'select (workspace_id), delete'],
    ['public.ask_turn_feedback', 'select (user_id, workspace_id), delete'],
    ['public.ask_turns', 'select (workspace_id), delete'],
    ['public.billing_accounts', 'select (id, owner_user_id, stripe_customer_id), update (stripe_customer_id, stripe_subscription_id)'],
    ['public.board_items', 'select (workspace_id), delete'],
    ['public.brief_access', 'select (workspace_id, user_id, email, invited_by), update (invited_by), delete'],
    ['public.business_fact_decisions', 'select (decided_by, workspace_id), update (decided_by), delete'],
    ['public.business_fact_overrides', 'select (created_by, workspace_id), update (created_by), delete'],
    ['public.business_facts', 'select (workspace_id), delete'],
    ['public.change_markers', 'select (workspace_id), delete'],
    ['public.change_readings', 'select (workspace_id), delete'],
    ['public.claim_calibration', 'select (workspace_id), delete'],
    ['public.claim_checks', 'select (workspace_id), delete'],
    ['public.connection_usage', 'select (workspace_id), delete'],
    ['public.connections', 'select (pipedream_account_id, workspace_id), delete'],
    ['public.content_drafts', 'select (workspace_id), delete'],
    ['public.conversion_postbacks', 'select (workspace_id), delete'],
    ['public.crawl_jobs', 'select (workspace_id), delete'],
    ['public.credit_ledger', 'select (actor_user_id, billing_account_id, workspace_id)'],
    ['public.destination_deliveries', 'select (workspace_id), delete'],
    ['public.destinations', 'select (created_by, workspace_id), update (created_by), delete'],
    ['public.device_codes', 'select (approved_by, workspace_id), delete'],
    ['public.device_marks', 'select (created_by, workspace_id), update (created_by), delete'],
    ['public.digest_email_log', 'select (workspace_id), delete'],
    ['public.digest_email_prefs', 'select (user_id, workspace_id), delete'],
    ['public.email_prefs', 'select (user_id, workspace_id), delete'],
    ['public.notice_sends', 'select (workspace_id), delete'],
    ['public.digests', 'select (workspace_id), delete'],
    ['public.email_log', 'select (user_id, workspace_id), update (error, recipient_masked)'],
    ['public.email_verifications', 'select (email, user_id), delete'],
    ['public.erase_owed', 'select (attempts, id), insert (audit_id, kind, subject), update (attempts, done_at, last_error)'],
    ['public.error_backfill_runs', 'select (workspace_id), delete'],
    ['public.error_lifecycle_p95', 'select (workspace_id), delete'],
    ['public.error_owner_predictions', 'select (workspace_id), delete'],
    ['public.error_owner_rules', 'select (created_by, workspace_id), update (created_by), delete'],
    ['public.error_owner_signatures', 'select (learned_from_workspace), delete'],
    ['public.errors_room_snapshot', 'select (workspace_id), delete'],
    ['public.events_archive_months', 'select (workspace_id), delete'],
    ['public.event_ids', 'select (workspace_id), delete'],
    ['public.event_mappings', 'select (workspace_id), delete'],
    ['public.event_mappings_dedup_backup', 'select (workspace_id), delete'],
    ['public.event_meaning_scans', 'select (workspace_id), delete'],
    ['public.event_meanings', 'select (set_by_user, workspace_id), update (set_by_user), delete'],
    ['public.events_v2', 'select (workspace_id), delete'],
    ['public.extra_visit_charges', 'select (account_id)'],
    ['public.fix_ledger', 'select (workspace_id), delete'],
    ['public.form_purpose_pages', 'select (workspace_id), delete'],
    ['public.form_purposes', 'select (set_by_user, undo_set_by_user, workspace_id), update (set_by_user, undo_set_by_user), delete'],
    ['public.funnel_daily', 'select (workspace_id), delete'],
    ['public.funnel_suggestions', 'select (workspace_id), delete'],
    ['public.funnels', 'select (workspace_id), delete'],
    ['public.gsc_capture_coverage', 'select (workspace_id), delete'],
    ['public.gsc_page_day', 'select (workspace_id), delete'],
    ['public.gsc_page_day_fresh', 'select (workspace_id), delete'],
    ['public.heatmap_site_day', 'select (workspace_id), delete'],
    ['public.gsc_sitemap_status', 'select (workspace_id), delete'],
    ['public.gsc_sitemap_submissions', 'select (actor_user_id, workspace_id), update (actor_user_id), delete'],
    ['public.gsc_url_inspections', 'select (workspace_id), delete'],
    ['public.heatmap_points', 'select (workspace_id), delete'],
    ['public.home_tile_prefs', 'select (user_id, workspace_id), delete'],
    ['public.insight_rule_stats', 'select (workspace_id), delete'],
    ['public.insight_runs', 'select (workspace_id), delete'],
    ['public.insights', 'select (workspace_id), delete'],
    ['public.internal_visitors', 'select (user_id), delete'],
    ['public.invites', 'select (email, invited_by, workspace_id), update (invited_by), delete'],
    ['public.issue_activity', 'select (user_id, workspace_id), update (user_id), delete'],
    ['public.issue_groups', 'select (workspace_id), delete'],
    ['public.lifecycle_email_log', 'select (user_id, workspace_id), delete'],
    ['public.loop_verdicts', 'select (workspace_id), delete'],
    ['public.mfa_recovery_codes', 'select (user_id), delete'],
    ['public.notification_prefs', 'select (user_id, workspace_id), delete'],
    ['public.notifications', 'select (recipient_id, workspace_id), delete'],
    ['public.oauth_authorization_codes', 'select (user_id, workspace_id), delete'],
    ['public.operator_reports', 'select (workspace_id), delete'],
    ['public.operator_runs', 'select (workspace_id), delete'],
    ['public.page_type_changes', 'select (set_by_user, workspace_id), update (set_by_user), delete'],
    ['public.page_type_crawl_asks', 'select (workspace_id), delete'],
    ['public.page_type_custom', 'select (created_by, workspace_id), update (created_by), delete'],
    ['public.page_type_eval_pages', 'select (workspace_id), delete'],
    ['public.page_type_rule_dismissals', 'select (workspace_id), delete'],
    ['public.page_type_rules', 'select (created_by, workspace_id), update (created_by), delete'],
    ['public.page_type_runs', 'select (workspace_id), delete'],
    ['public.page_types', 'select (set_by_user, workspace_id), update (set_by_user), delete'],
    ['public.payments', 'select (billing_account_id, workspace_id)'],
    ['public.plan_change_requests', 'select (actor_user_id, billing_account_id, workspace_id), delete'],
    ['public.plan_overrides', 'select (actor_user_id, billing_account_id)'],
    ['public.platform_spend_holds', 'select (workspace_id), delete'],
    ['public.price_book_moves', 'select (billing_account_id)'],
    ['public.price_book_notices', 'select (billing_account_id)'],
    ['public.price_book_versions', 'select (created_by)'],
    ['public.promo_codes', 'select (created_by)'],
    ['public.promo_redemptions', 'select (actor_user_id, billing_account_id)'],
    ['public.proposal_blocks', 'select (workspace_id), delete'],
    ['public.proposals', 'select (workspace_id), delete'],
    ['public.queued_actions', 'select (workspace_id), delete'],
    ['public.releases', 'select (workspace_id), delete'],
    ['public.reoffer_offered', 'select (billing_account_id)'],
    ['public.replay_blobs', 'select (workspace_id), delete'],
    ['public.replay_chunks', 'select (workspace_id), delete'],
    ['public.replay_picks', 'select (workspace_id), delete'],
    ['public.replay_recordings', 'select (workspace_id), delete'],
    ['public.replay_watched', 'select (user_id, workspace_id), delete'],
    ['public.rollup_daily_dirty', 'select (workspace_id), delete'],
    ['public.rollup_daily_events', 'select (workspace_id), delete'],
    ['public.rollup_daily_paths', 'select (workspace_id), delete'],
    ['public.rollup_daily_stage_visitors', 'select (workspace_id), delete'],
    ['public.rollup_daily_state', 'select (workspace_id), delete'],
    ['public.rollup_day', 'select (workspace_id), delete'],
    ['public.rollup_heat_day', 'select (workspace_id), delete'],
    ['public.rollup_heat_hour', 'select (workspace_id), delete'],
    ['public.rollup_hour', 'select (workspace_id), delete'],
    ['public.rollup_lcp_day', 'select (workspace_id), delete'],
    ['public.rollup_local_day', 'select (workspace_id), delete'],
    ['public.rollup_local_day_dirty', 'select (workspace_id), delete'],
    ['public.rollup_local_day_state', 'select (workspace_id), delete'],
    ['public.rollup_session_day', 'select (workspace_id), delete'],
    ['public.rollup_session_hour', 'select (workspace_id), delete'],
    ['public.rollup_state', 'select (workspace_id), delete'],
    ['public.rollup_vitals_day', 'select (workspace_id), delete'],
    ['public.scan_account_links', 'select (email, user_id), delete'],
    ['public.scan_report_emails', 'select (email), delete'],
    ['public.screenshots', 'select (storage_path, workspace_id), delete'],
    ['public.seo_ai_mention_pulls', 'select (workspace_id), delete'],
    ['public.seo_ai_mentions', 'select (workspace_id), delete'],
    ['public.seo_ai_visibility_attempts', 'select (workspace_id), delete'],
    ['public.seo_ai_policy_ack', 'select (workspace_id), delete'],
    ['public.seo_audit_runs', 'select (notify_requested_by, task_id, workspace_id), update (notify_requested_by), delete'],
    ['public.seo_backlink_lists', 'select (workspace_id), delete'],
    ['public.seo_backlink_snapshots', 'select (workspace_id), delete'],
    ['public.seo_brief_checks', 'select (workspace_id), delete'],
    ['public.seo_brief_versions', 'select (workspace_id), delete'],
    ['public.seo_brief_judgements', 'select (workspace_id), delete'],
    ['public.seo_briefs', 'select (notify_requested_by, workspace_id), update (notify_requested_by), delete'],
    ['public.seo_change_alerts', 'select (workspace_id), delete'],
    ['public.seo_competitor_scores', 'select (workspace_id), delete'],
    ['public.seo_competitor_sightings', 'select (workspace_id), delete'],
    ['public.seo_competitors', 'select (workspace_id), delete'],
    ['public.seo_custom_rules', 'select (workspace_id), delete'],
    ['public.seo_domain_overviews', 'select (workspace_id), delete'],
    ['public.seo_drafts', 'select (workspace_id), delete'],
    ['public.seo_flow_keyword_pool', 'select (workspace_id), delete'],
    ['public.seo_flow_runs', 'select (workspace_id), delete'],
    ['public.seo_gsc_queries_snapshot', 'select (workspace_id), delete'],
    ['public.seo_gsc_query_day', 'select (workspace_id), delete'],
    ['public.seo_gsc_query_day_fresh', 'select (workspace_id), delete'],
    ['public.seo_issue_on_purpose', 'select (workspace_id), delete'],
    ['public.seo_issue_not_a_problem_pages', 'select (workspace_id), delete'],
    ['public.seo_keyword_discoveries', 'select (workspace_id), delete'],
    ['public.seo_keyword_discovery_pulls', 'select (workspace_id), delete'],
    ['public.seo_keyword_enrichment', 'select (workspace_id), delete'],
    ['public.seo_keyword_month_adds', 'select (workspace_id), delete'],
    ['public.seo_keyword_page_map', 'select (workspace_id), delete'],
    ['public.seo_keyword_research', 'select (workspace_id), delete'],
    ['public.seo_link_gap_pulls', 'select (workspace_id), delete'],
    ['public.seo_link_gaps', 'select (workspace_id), delete'],
    ['public.seo_log_coverage', 'select (workspace_id), delete'],
    ['public.seo_log_hits_daily', 'select (workspace_id), delete'],
    ['public.seo_opportunities', 'select (workspace_id), delete'],
    ['public.seo_press_claims', 'select (workspace_id), delete'],
    ['public.seo_prompt_runs', 'select (workspace_id), delete'],
    ['public.seo_rank_intents', 'select (notify_requested_by, workspace_id), update (notify_requested_by), delete'],
    ['public.seo_rank_keyword_meta', 'select (workspace_id), delete'],
    ['public.seo_rank_targets', 'select (workspace_id), delete'],
    ['public.seo_report_shares', 'select (workspace_id), delete'],
    ['public.seo_report_templates', 'select (workspace_id), delete'],
    ['public.seo_research_results', 'select (workspace_id), delete'],
    ['public.seo_saved_keywords', 'select (workspace_id), delete'],
    ['public.seo_serp_checks', 'select (workspace_id), delete'],
    ['public.seo_site_access', 'select (workspace_id), delete'],
    ['public.seo_site_context', 'select (workspace_id), delete'],
    ['public.seo_speed_batches', 'select (workspace_id), delete'],
    ['public.seo_speed_items', 'select (workspace_id), delete'],
    ['public.seo_speed_results', 'select (workspace_id), delete'],
    ['public.seo_white_label', 'select (workspace_id), delete'],
    ['public.session_paths', 'select (workspace_id), delete'],
    ['public.sessions', 'select (workspace_id), delete'],
    ['public.share_invites', 'select (email, invited_by), delete'],
    ['public.share_links', 'select (created_by, workspace_id), delete'],
    ['public.shopify_link_tokens', 'select (used_by, workspace_id), delete'],
    ['public.shopify_shops', 'select (owner_user_id, workspace_id), delete'],
    ['public.signup_attributions', 'select (user_id, workspace_id), delete'],
    ['public.site_reviews', 'select (created_by, workspace_id), update (created_by), delete'],
    ['public.site_types', 'select (previous_set_by_user, set_by_user, workspace_id), update (previous_set_by_user, set_by_user), delete'],
    ['public.source_maps', 'select (workspace_id), delete'],
    ['public.stripe_events', 'select (workspace_id), delete'],
    ['public.stripe_money_events', 'select (billing_account_id, workspace_id)'],
    ['public.swap_experiments', 'select (workspace_id), delete'],
    ['public.swaps', 'select (created_by, workspace_id), update (created_by), delete'],
    ['public.telegram_link_codes', 'select (workspace_id), delete'],
    ['public.telegram_links', 'select (workspace_id), delete'],
    ['public.tenant_schedules', 'select (workspace_id), delete'],
    ['public.todo_premarks', 'select (workspace_id), delete'],
    ['public.todo_source_checks', 'select (workspace_id), delete'],
    ['public.todos', 'select (workspace_id), delete'],
    ['public.vendor_calls', 'select (account_id, workspace_id)'],
    ['public.view_as_grants', 'select (actor_id, workspace_id)'],
    ['public.visitors', 'select (workspace_id), delete'],
    ['public.waitlist', 'select (email), delete'],
    ['public.watch_baselines', 'select (workspace_id), delete'],
    ['public.watch_trips', 'select (workspace_id), delete'],
    ['public.wb_visitor_day', 'select (workspace_id), delete'],
    ['public.wb_visitor_day_dirty', 'select (workspace_id), delete'],
    ['public.wb_visitor_day_state', 'select (workspace_id), delete'],
    ['public.wb_visitor_day_step', 'select (workspace_id), delete'],
    ['public.workspace_members', 'select (email, user_id, workspace_id), delete'],
    ['public.workspace_stats', 'select (workspace_id), delete'],
    ['public.workspaces', 'select (billing_account_id, id, stripe_customer_id), delete'],
    ['spider.crawl_jobs', 'select (tenant)'],
    ['spider.run_summaries', 'select (tenant)'],
    ['spider.runs', 'select (id, tenant)']
  ] loop
    if to_regclass(g[1]) is not null then
      execute format('grant %s on table %s to cvl_eraser', g[2], g[1]);
    end if;
  end loop;
end $$;

do $$ begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'seo_briefs' and column_name = 'notify_email_requested_by') then
    grant select (notify_email_requested_by), update (notify_email_requested_by) on table public.seo_briefs to cvl_eraser;
  end if;
end $$;

do $$ begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'ask_turns' and column_name = 'member_id') then
    grant select (member_id), update (member_id) on table public.ask_turns to cvl_eraser;
  end if;
end $$;

do $$ begin
  if to_regclass('public.ask_step_writes') is not null then
    grant select (workspace_id), delete on table public.ask_step_writes to cvl_eraser;
  end if;
end $$;

do $$
declare
  t text;
begin
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and not c.relispartition
       and c.relname ~ '^events_v2_.+$'
       and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'workspace_id' and not a.attisdropped)
  loop
    execute format('grant select (workspace_id), delete on table public.%I to cvl_eraser', t);
  end loop;
end $$;

do $$
declare
  t text;
  cols text;
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    return;
  end if;
  for t in
    select x from unnest(array[
      'public.events_v2', 'public.heatmap_points', 'public.replay_chunks', 'public.replay_recordings',
      'public.replay_picks', 'public.replay_watched', 'public.session_paths', 'public.sessions', 'public.visitors',
      'public.wb_visitor_day', 'public.wb_visitor_day_step'
    ]) x
    union all
    select 'public.' || quote_ident(c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and not c.relispartition and c.relname ~ '^events_v2_.+$'
       and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'visitor_id' and not a.attisdropped)
  loop
    if to_regclass(t) is null then
      continue;
    end if;
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into cols
      from pg_attribute a
     where a.attrelid = t::regclass and a.attnum > 0 and not a.attisdropped
       and a.attname !~* '(secret|hash|sealed|password|^token$|^public_key$)';
    execute format('grant select (%s), delete on table %s to cvl_eraser', cols, t);
  end loop;
  if to_regclass('public.admin_hourly') is not null then
    grant select (workspace_id, visitor_ids, session_ids), update (visitor_ids, session_ids) on table public.admin_hourly to cvl_eraser;
  end if;
  if to_regclass('public.rollup_hour') is not null and to_regclass('public.rollup_session_hour') is not null then
    grant select (ids), update (ids) on table public.rollup_hour, public.rollup_session_hour to cvl_eraser;
  end if;
  if to_regclass('public.rollup_hour') is not null then
    grant select (workspace_id, grain, hour, latest), update (latest) on table public.rollup_hour to cvl_eraser;
  end if;
  if to_regclass('public.rollup_local_day') is not null then
    grant select (workspace_id, grain, ids, latest), update (ids, latest) on table public.rollup_local_day to cvl_eraser;
  end if;
end $$;

comment on role cvl_eraser is
  'The quiet-account eraser (lifecycle-email''s erase step only) — 0308. Exactly the erase plan''s columns (packages/db/src/gdpr-eraser.ts); auth.users only through admin_private.gdpr_user_email(). Password set out of band.';
