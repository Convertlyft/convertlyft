/**
 * The GDPR erase plan, as data (admin module A10; decisions doc §6.4, §5, §7; R24).
 *
 * Every table that can hold a workspace's or a person's rows is named here
 * with what an erase does to it. `gdpr-table-coverage.test.ts` walks the live
 * schema and fails when a table carrying one of KEY_COLUMNS (or a foreign key
 * to workspaces, billing_accounts or auth.users) is not in this list, and the
 * CLI refuses to run against a database where that is true. So a table added
 * next month is either decided here or nothing is erased at all.
 *
 * WHAT EACH ACTION MEANS
 *   erase      the matching rows are deleted.
 *   anonymise  the row is kept and the named columns are overwritten.
 *   redact     admin_audit only: kept forever, PII nulled by the one
 *              SECURITY DEFINER function 0253 allows to touch it.
 *   scrub_array  the person's id is removed from a uuid[] column
 *              (array_remove); the row and the other ids in it stay.
 *   keep       counted, never changed. Deletes do not rewrite history (§5):
 *              receipts and cost records outlive the site and the account.
 *   spider     the SEO spider's own rows (schema spider): removed through the
 *              spider's API, run by run, never by this database connection.
 *
 * ORDER. The workspaces are deleted first so every ON DELETE CASCADE and every
 * "the parent is gone" append-only guard (credit_ledger, stripe_events,
 * fix_ledger after 0261) runs as designed; the entries below then remove what
 * no foreign key reaches, in list order.
 */

/** What a column holds. `credential` is api_audit's `pat:<token_id>` /
 *  `sk:<workspace>` / `session:<workspace>` vocabulary. */
export type IdKind = 'workspace' | 'user' | 'account' | 'email' | 'credential';

export type PlanAction = 'erase' | 'anonymise' | 'redact' | 'scrub_array' | 'keep' | 'spider';

export interface TablePlan {
  /** schema.table */
  table: string;
  action: PlanAction;
  /** The column holding each kind of id; a row matches when any of them does. */
  match: Partial<Record<IdKind, string>>;
  /** anonymise only: column → SQL expression written in its place. */
  set?: Record<string, string>;
  why: string;
}

/** Column names that mark a table as holding someone's rows. A table with one
 *  of these (or an FK to workspaces / billing_accounts / auth.users) must be in
 *  TABLE_PLAN. */
export const KEY_COLUMNS = [
  'workspace_id', 'user_id', 'account_id', 'billing_account_id', 'owner_user_id', 'actor_user_id',
  'actor_id', 'tenant', 'learned_from_workspace', 'created_by', 'invited_by', 'approved_by',
  'flagged_by', 'email',
] as const;

/** Parents whose foreign keys mark a table as personal. */
export const KEY_PARENTS = ['public.workspaces', 'public.billing_accounts', 'auth.users'] as const;

/** Schemas that are not ours to plan: GoTrue's own (deleted through its admin
 *  API) and the database's catalogues. */
export const UNPLANNED_SCHEMAS = ['auth', 'pg_catalog', 'information_schema', 'partman', 'cron', 'storage', 'vault', 'extensions', 'realtime', 'supabase_functions', 'net', 'graphql', 'graphql_public', 'pgsodium', 'pgsodium_masks', 'supabase_migrations'] as const;

/** A partition pg_partman detached from events_v2 at 12 months (0015): a plain
 *  table named events_v2_<suffix>, no longer reached through the parent. */
export const DETACHED_EVENTS_PATTERN = /^public\.events_v2_.+$/;

const WORKSPACE_CASCADE_WHY = 'workspace content; ON DELETE CASCADE from workspaces';

/** Tables whose every row belongs to one workspace, by an ON DELETE CASCADE
 *  foreign key on workspace_id and nothing else that names a person. */
const WORKSPACE_CONTENT = [
  'agent_claim_checks', 'agent_memory', 'alert_checks', 'alert_notifications', 'api_audit_daily', 'api_receipts',
  'api_tool_usage', 'app_open_days', 'ask_conversations', 'ask_feed_approvals', 'ask_pins',
  'ask_presses', 'ask_projects', 'ask_step_writes', 'ask_steps', 'ask_turns', 'board_items', 'business_fact_decisions', 'business_fact_overrides', 'business_facts', 'change_markers', 'change_readings', 'claim_calibration', 'claim_checks', 'connection_usage', 'connections',
  'content_drafts', 'conversion_postbacks', 'crawl_jobs', 'destination_deliveries',
  'digest_email_log', 'digests', 'error_backfill_runs', 'error_owner_predictions',
  'event_mappings', 'event_meaning_scans', 'event_meanings', 'events_archive_months', 'fix_ledger', 'form_purpose_pages', 'form_purposes', 'funnels', 'gsc_capture_coverage', 'gsc_page_day', 'gsc_page_day_fresh',
  'gsc_sitemap_status', 'gsc_sitemap_submissions',
  'gsc_url_inspections', 'heatmap_points', 'heatmap_site_day', 'insight_rule_stats', 'insight_runs', 'insights',
  'issue_groups', 'loop_verdicts', 'operator_reports', 'operator_runs', 'page_type_changes', 'page_type_crawl_asks', 'page_type_eval_pages', 'page_type_rule_dismissals', 'page_type_runs', 'page_types',
  'proposal_blocks', 'proposals',
  'queued_actions', 'releases', 'replay_blobs', 'replay_chunks', 'replay_picks', 'replay_recordings',
  'rollup_state', 'screenshots', 'seo_ai_mention_pulls', 'seo_ai_mentions',
  'seo_ai_policy_ack', 'seo_ai_visibility_attempts', 'seo_audit_runs', 'seo_backlink_lists', 'seo_backlink_snapshots', 'seo_brief_checks', 'seo_brief_judgements', 'seo_brief_versions', 'seo_briefs',
  'seo_change_alerts', 'seo_competitor_scores', 'seo_competitor_sightings', 'seo_competitors',
  'seo_custom_rules', 'seo_domain_overviews', 'seo_drafts', 'seo_flow_keyword_pool', 'seo_flow_runs',
  'seo_issue_on_purpose', 'seo_issue_not_a_problem_pages',
  'seo_gsc_queries_snapshot', 'seo_gsc_query_day', 'seo_gsc_query_day_fresh', 'seo_keyword_discoveries', 'seo_keyword_discovery_pulls', 'seo_keyword_enrichment',
  'seo_keyword_month_adds',
  'seo_keyword_page_map', 'seo_keyword_research', 'seo_link_gap_pulls', 'seo_link_gaps',
  'seo_log_coverage', 'seo_log_hits_daily', 'seo_opportunities', 'seo_press_claims', 'seo_prompt_runs',
  'seo_rank_intents', 'seo_rank_keyword_meta', 'seo_rank_targets', 'seo_report_shares', 'seo_report_templates',
  'seo_research_results', 'seo_saved_keywords', 'seo_serp_checks', 'seo_site_access',
  'seo_site_context', 'seo_speed_batches', 'seo_speed_items', 'seo_speed_results', 'seo_white_label',
  'session_paths', 'sessions', 'source_maps', 'stripe_events', 'swap_experiments', 'telegram_link_codes', 'telegram_links',
  'tenant_schedules', 'todo_premarks', 'todo_source_checks', 'todos', 'visitors', 'watch_baselines', 'watch_trips', 'workspace_stats',
] as const;

const ws = 'workspace_id';

/** 0257's own anonymised vocabulary for a registry row. */
const REGISTRY_LABEL = "case kind when 'workspace' then 'Deleted site ' when 'billing_account' then 'Deleted account ' else 'Deleted person ' end || left(entity_id::text, 8)";

export const TABLE_PLAN: readonly TablePlan[] = [
  { table: 'public.workspaces', action: 'erase', match: { workspace: 'id', account: 'billing_account_id' }, why: 'the site itself; deleted first so every cascade runs' },
  ...WORKSPACE_CONTENT.map((t): TablePlan => ({ table: `public.${t}`, action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY })),

  // The four §6.4 names: no foreign key, so nothing cascades to them.
  { table: 'public.events_v2', action: 'erase', match: { workspace: ws }, why: 'raw events, partitioned, no FK; deleting through the parent reaches every attached partition' },
  { table: 'public.api_audit', action: 'erase', match: { workspace: ws, credential: 'credential' }, why: 'API call log, no FK' },
  { table: 'public.event_ids', action: 'erase', match: { workspace: ws }, why: 'ingest dedupe ids, no FK' },
  { table: 'public.event_mappings_dedup_backup', action: 'erase', match: { workspace: ws }, why: 'one-off backup of removed mappings, no FK' },
  // Keyed by credential only (no workspace column): the tokens' own quota and replay cache.
  { table: 'public.api_quota', action: 'erase', match: { credential: 'credential' }, why: 'rate-limit counters of the erased credentials' },
  { table: 'public.api_idempotency_keys', action: 'erase', match: { credential: 'credential' }, why: 'stored API responses of the erased credentials' },

  // Workspace content that also names a person.
  { table: 'public.seo_briefs', action: 'scrub_array', match: { user: 'notify_requested_by' }, why: 'people who asked to be told when a brief finished (uuid[], 0272); only their id is removed' },
  { table: 'public.seo_briefs', action: 'scrub_array', match: { user: 'notify_email_requested_by' }, why: 'people who asked to be emailed when a brief finished (uuid[], 0414); only their id is removed' },
  { table: 'public.seo_audit_runs', action: 'anonymise', match: { user: 'notify_requested_by' }, set: { notify_requested_by: 'null' }, why: 'who asked to be told when an audit finished (scalar uuid, 0272); the run stays' },
  { table: 'public.gsc_sitemap_submissions', action: 'anonymise', match: { user: 'actor_user_id' }, set: { actor_user_id: 'null' }, why: 'who submitted a sitemap (scalar uuid, 0316); the log row stays' },
  { table: 'public.seo_rank_intents', action: 'anonymise', match: { user: 'notify_requested_by' }, set: { notify_requested_by: 'null' }, why: 'who asked to be told when a rank check finished (scalar uuid, 0272); the intent stays' },
  { table: 'public.ask_turns', action: 'anonymise', match: { user: 'member_id' }, set: { member_id: 'null' }, why: 'who asked an Ask question in another site (0534, CVL-648; FK is SET NULL); the turn stays, and no step credential can be minted for it again' },
  // CVL-770 item 5 (S24, migration 0560, planned ahead so 0560 can be applied): a press card names who asked and who pressed
  // (both FK SET NULL); the card and its audit stay with the site.
  { table: 'public.ask_presses', action: 'anonymise', match: { user: 'member_id' }, set: { member_id: 'null' }, why: 'who asked for an Ask change card in another site (0560, CVL-770; FK is SET NULL); the card and its audit stay' },
  { table: 'public.ask_presses', action: 'anonymise', match: { user: 'pressed_by' }, set: { pressed_by: 'null' }, why: 'who pressed Apply on an Ask change card in another site (0560, CVL-770; FK is SET NULL); the card and its audit stay' },
  { table: 'public.workspace_members', action: 'erase', match: { workspace: ws, user: 'user_id', email: 'email' }, why: 'membership; the person leaves every workspace, not only their own' },
  { table: 'public.invites', action: 'erase', match: { workspace: ws, email: 'email' }, why: 'invitations of the site and to the person' },
  { table: 'public.invites', action: 'anonymise', match: { user: 'invited_by' }, set: { invited_by: 'null' }, why: 'invites the person sent in another site stay; who sent them goes (FK is SET NULL)' },
  { table: 'public.brief_access', action: 'erase', match: { workspace: ws, user: 'user_id', email: 'email' }, why: 'writer invites to a brief: of the site, and to the person by address or account (0437)' },
  { table: 'public.brief_access', action: 'anonymise', match: { user: 'invited_by' }, set: { invited_by: 'null' }, why: 'writer invites the person sent in another site stay; who sent them goes (FK is SET NULL)' },
  { table: 'public.share_links', action: 'erase', match: { workspace: ws, user: 'created_by' }, why: 'share links (cascade from workspace and from auth.users)' },
  { table: 'public.share_invites', action: 'erase', match: { user: 'invited_by', email: 'email' }, why: 'share invitations by or to the person' },
  { table: 'public.api_tokens', action: 'erase', match: { workspace: ws, user: 'created_by' }, why: 'tokens of the site and tokens the person minted' },
  { table: 'public.api_tokens', action: 'anonymise', match: { user: 'flagged_by' }, set: { flagged_by: 'null' }, why: 'who flagged a token elsewhere (FK is SET NULL)' },
  // 0557 (CVL-750 S1): who set an owner override of a Business fact in another site; the override stays.
  { table: 'public.business_fact_overrides', action: 'anonymise', match: { user: 'created_by' }, set: { created_by: 'null' }, why: 'who set a Business fact override in another site (FK is SET NULL); the override stays' },
  // 0559 (CVL-750 S3): who decided a Business fact (Yes / No / Edit / Undo) in another site; the decision stays.
  { table: 'public.business_fact_decisions', action: 'anonymise', match: { user: 'decided_by' }, set: { decided_by: 'null' }, why: 'who decided a Business fact in another site (FK is SET NULL); the decision stays' },
  { table: 'public.destinations', action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY },
  { table: 'public.destinations', action: 'anonymise', match: { user: 'created_by' }, set: { created_by: 'null' }, why: 'who created a destination elsewhere (FK is SET NULL)' },
  { table: 'public.swaps', action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY },
  { table: 'public.swaps', action: 'anonymise', match: { user: 'created_by' }, set: { created_by: 'null' }, why: 'who created a swap elsewhere (FK is SET NULL)' },
  { table: 'public.device_marks', action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY },
  { table: 'public.device_marks', action: 'anonymise', match: { user: 'created_by' }, set: { created_by: 'null' }, why: 'who marked a device in another site (plain uuid, no FK)' },
  { table: 'public.site_reviews', action: 'erase', match: { workspace: ws }, why: `${WORKSPACE_CASCADE_WHY}; the PDFs go with the reviews bucket prefix` },
  { table: 'public.site_reviews', action: 'anonymise', match: { user: 'created_by' }, set: { created_by: 'null' }, why: 'who asked for a review in another site (plain uuid, no FK); the review stays' },
  { table: 'public.error_owner_rules', action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY },
  { table: 'public.error_owner_rules', action: 'anonymise', match: { user: 'created_by' }, set: { created_by: 'null' }, why: 'who wrote an error-owner rule in another site (plain uuid, no FK)' },
  // 0311 (Page types PT5): who set a page's type in another site (plain uuid, no FK); the type stays.
  { table: 'public.page_types', action: 'anonymise', match: { user: 'set_by_user' }, set: { set_by_user: 'null' }, why: 'who set a page type in another site (plain uuid, no FK); the type stays' },
  { table: 'public.page_type_changes', action: 'anonymise', match: { user: 'set_by_user' }, set: { set_by_user: 'null' }, why: 'who changed a page type in another site (plain uuid; the append-only trigger lets exactly this through)' },
  // 0319 (Page types PT9): your page type rules; who made one in another site (plain uuid, no FK). The rule stays.
  { table: 'public.page_type_rules', action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY },
  { table: 'public.page_type_rules', action: 'anonymise', match: { user: 'created_by' }, set: { created_by: 'null' }, why: 'who made a page type rule in another site (plain uuid, no FK); the rule stays' },
  // 0325 (Page types PT27): your site's type; who set it in another site (plain uuid, no FK). The type stays.
  { table: 'public.site_types', action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY },
  { table: 'public.site_types', action: 'anonymise', match: { user: 'set_by_user' }, set: { set_by_user: 'null' }, why: 'who set the site type in another site (plain uuid, no FK); the type stays' },
  { table: 'public.site_types', action: 'anonymise', match: { user: 'previous_set_by_user' }, set: { previous_set_by_user: 'null' }, why: 'who had set the site type before the last answer (its Undo), in another site; the type stays' },
  // 0326 (Page types PT24): your own page types; who added one in another site (plain uuid, no FK). The type stays.
  { table: 'public.page_type_custom', action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY },
  { table: 'public.page_type_custom', action: 'anonymise', match: { user: 'created_by' }, set: { created_by: 'null' }, why: 'who added a page type of their own in another site (plain uuid, no FK); the type stays' },
  // 0327 (Page types PT25): who corrected a form's purpose in another site (plain uuid, no FK); the purpose stays.
  { table: 'public.form_purposes', action: 'anonymise', match: { user: 'set_by_user' }, set: { set_by_user: 'null' }, why: 'who set what a form is for in another site (plain uuid, no FK); the purpose stays' },
  { table: 'public.form_purposes', action: 'anonymise', match: { user: 'undo_set_by_user' }, set: { undo_set_by_user: 'null' }, why: 'who had set a form before the last correction, kept for its Undo (plain uuid, no FK)' },
  // 0328 (Page types PT26): who set what an event means in another site (plain uuid, no FK); the meaning stays.
  { table: 'public.event_meanings', action: 'anonymise', match: { user: 'set_by_user' }, set: { set_by_user: 'null' }, why: 'who set what an event means in another site (plain uuid, no FK); the meaning stays' },
  { table: 'public.device_codes', action: 'erase', match: { workspace: ws, user: 'approved_by' }, why: 'device sign-in codes' },
  { table: 'public.oauth_authorization_codes', action: 'erase', match: { workspace: ws, user: 'user_id' }, why: 'OAuth codes' },
  { table: 'public.signup_attributions', action: 'erase', match: { workspace: ws, user: 'user_id' }, why: 'how the person signed up' },
  { table: 'public.alert_rules', action: 'erase', match: { workspace: ws, user: 'user_id' }, why: 'alert rules of the site and those addressed to the person' },
  { table: 'public.digest_email_prefs', action: 'erase', match: { workspace: ws, user: 'user_id' }, why: 'email preferences' },
  // 0391 (CVL-388 S22): one switch per kind of email.
  { table: 'public.email_prefs', action: 'erase', match: { workspace: ws, user: 'user_id' }, why: 'email preferences, per kind of email' },
  // 0394 (CVL-388 S23): the urgent / Ready for you budget ledger (no person in it).
  { table: 'public.notice_sends', action: 'erase', match: { workspace: ws }, why: 'which urgent and Ready for you notices a site was sent' },
  { table: 'public.home_tile_prefs', action: 'erase', match: { workspace: ws, user: 'user_id' }, why: 'which metrics the person put in Home’s tiles' },
  { table: 'public.ask_turn_feedback', action: 'erase', match: { workspace: ws, user: 'user_id' }, why: 'Helpful / Not helpful on an Ask answer, one row per member (CVL-664, 0571)' },
  // 0272 (#7): the bell's items and "What to send where" — the site's, and the person's in every site.
  { table: 'public.notifications', action: 'erase', match: { workspace: ws, user: 'recipient_id' }, why: 'bell items of the site and those addressed to the person' },
  { table: 'public.notification_prefs', action: 'erase', match: { workspace: ws, user: 'user_id' }, why: 'notification preferences' },
  { table: 'public.replay_watched', action: 'erase', match: { workspace: ws, user: 'user_id' }, why: 'E7 (0286): which recordings the person watched, in their sites and others' },
  { table: 'public.lifecycle_email_log', action: 'erase', match: { workspace: ws, user: 'user_id' }, why: 'lifecycle email claims' },
  { table: 'public.issue_activity', action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY },
  { table: 'public.issue_activity', action: 'anonymise', match: { user: 'user_id' }, set: { user_id: 'null' }, why: 'what the person did in another site stays; who did it goes' },
  { table: 'public.email_verifications', action: 'erase', match: { user: 'user_id', email: 'email' }, why: 'sign-up verification tokens' },
  { table: 'public.internal_visitors', action: 'erase', match: { user: 'user_id' }, why: 'the person marked as an internal visitor' },
  { table: 'corpus.internal_users', action: 'erase', match: { user: 'user_id' }, why: 'the person marked internal in the research corpus' },
  { table: 'public.waitlist', action: 'erase', match: { email: 'email' }, why: 'waitlist address' },
  { table: 'public.scan_report_emails', action: 'erase', match: { email: 'email' }, why: 'free-scan report address' },
  { table: 'public.scan_account_links', action: 'erase', match: { email: 'email', user: 'user_id' }, why: '0540 (CVL-567): the free-scan email\'s account link, by its address or the account a failed press made' },
  { table: 'public.error_owner_signatures', action: 'erase', match: { workspace: 'learned_from_workspace' }, why: 'hosts and paths learned from the site' },

  // Kept: deletes do not rewrite history (§5).
  { table: 'public.billing_accounts', action: 'anonymise', match: { account: 'id', user: 'owner_user_id' }, set: { stripe_customer_id: 'null', stripe_subscription_id: 'null' }, why: 'kept so credit_ledger (which cascades on account delete) survives; Stripe ids go with the Stripe customer' },
  { table: 'public.credit_ledger', action: 'keep', match: { workspace: ws, account: 'billing_account_id', user: 'actor_user_id' }, why: 'receipts survive the site (FK SET NULL) and the account (row kept); ids only, append-only' },
  { table: 'public.platform_spend_holds', action: 'erase', match: { workspace: ws }, why: '0539: a paid call\'s worst case held on the platform day for at most 15 minutes, by workspace_id only (no person); ON DELETE CASCADE from workspaces, and the erase deletes any a run left (0549 grants cvl_eraser that)' },
  { table: 'public.vendor_calls', action: 'keep', match: { workspace: ws, account: 'account_id' }, why: '0265: FK-free cost record that outlives the site; ids only, append-only' },
  { table: 'public.account_usage_month', action: 'erase', match: { account: 'account_id' }, why: '0267: the three meters per billing account per month; counts of the erased account go with it' },
  { table: 'public.extra_visit_charges', action: 'keep', match: { account: 'account_id' }, why: 'CVL-590 (0524): what was invoiced for extra visits, a receipt like credit_ledger; ids and amounts only' },
  { table: 'public.email_log', action: 'anonymise', match: { workspace: ws, user: 'user_id' }, set: { recipient_masked: "'[erased]'", error: 'null' }, why: '0258: FK-free delivery record kept; the masked address goes' },
  { table: 'corpus.runs', action: 'keep', match: { workspace: ws }, why: 'tombstoned and class-A purged by corpus_forget_workspace (0185) when the workspace row is deleted' },
  { table: 'corpus.forgotten_workspaces', action: 'keep', match: { workspace: ws }, why: 'the corpus tombstone list itself (written by that trigger)' },
  // 0603 (CVL-984): the operator workbench's own notebook. No visitor data (headline figures at save time only); site_id
  // is SET NULL when the site is deleted, and created_by is 'owner' or 'claude', never a user id.
  { table: 'operator.workbench_notes', action: 'keep', match: { workspace: 'site_id', user: 'created_by' }, why: "0603: the operator's own workbench notes, no visitor data; site_id SET NULL with the site, created_by 'owner' or 'claude'" },
  // 0615 (CVL-994 B6): the workbench's edits on past visits and each edited visit's old values (session ids and channel or
  // flag values, no person); approved_by is the operator's own sign-in. Both cascade with the site.
  ...['workbench_edits', 'workbench_edit_rows']
    .map((t): TablePlan => ({ table: `operator.${t}`, action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY })),
  // The audit line keeps what was done; the operator's sign-in that approved or undid it goes.
  { table: 'operator.workbench_edits', action: 'anonymise', match: { email: 'approved_by' }, set: { approved_by: "'erased'" }, why: '0615: who approved a workbench edit (a sign-in address); the edit and its undo stay' },
  { table: 'operator.workbench_edits', action: 'anonymise', match: { email: 'undone_by' }, set: { undone_by: "'erased'" }, why: '0615: who undid a workbench edit (a sign-in address); the edit stays' },

  // The spider's hot store (0202): its rows, its API.
  { table: 'spider.runs', action: 'spider', match: { workspace: 'tenant' }, why: "the spider's runs; removed by DELETE /api/crawl/runs/:id" },
  { table: 'spider.crawl_jobs', action: 'spider', match: { workspace: 'tenant' }, why: "the spider's queue; cascades from spider.runs on the spider's own delete" },
  // CVL-461 S41 (0475): kept past retention, so erased by tenant — with spider.run_issue_summaries, its per-run child rows.
  { table: 'spider.run_summaries', action: 'spider', match: { workspace: 'tenant' }, why: "each finished crawl's kept counts (and spider.run_issue_summaries); removed by DELETE /api/crawl/summaries for the tenant" },

  // Admin tables (0253). The CLI refuses a person who is an active admin.
  { table: 'public.admin_audit', action: 'redact', match: { user: 'actor_id' }, why: 'kept forever; actor_email, ip and user_agent nulled by admin_private.admin_audit_redact' },
  { table: 'public.admin_users', action: 'anonymise', match: { user: 'user_id', email: 'email' }, set: { email: "'[erased]'" }, why: 'a revoked admin row is kept for the audit trail; the address goes' },
  { table: 'public.admin_users', action: 'keep', match: { user: 'created_by' }, why: 'which admin created another admin: an id, kept for the audit trail' },
  { table: 'public.admin_sessions', action: 'anonymise', match: { user: 'actor_id' }, set: { ip: 'null', user_agent: 'null' }, why: 'session rows kept for the audit trail; ip and browser go' },
  { table: 'public.admin_refusals', action: 'anonymise', match: { user: 'actor_id' }, set: { ip: 'null' }, why: 'refusal rows kept for alerting; ip goes' },
  // Admin reporting (A5, 0257). The registry is the anonymised record of what existed (§5, R17).
  { table: 'public.admin_entity_registry', action: 'anonymise', match: { workspace: 'entity_id' }, set: { label: REGISTRY_LABEL, deleted_at: 'coalesce(deleted_at, now())', deleted_reason: "coalesce(deleted_reason, 'deleted')" }, why: 'R17: the site stays counted as deleted, under the anonymised label its delete trigger also writes' },
  { table: 'public.admin_entity_registry', action: 'anonymise', match: { account: 'entity_id' }, set: { label: REGISTRY_LABEL, deleted_at: 'coalesce(deleted_at, now())', deleted_reason: "coalesce(deleted_reason, 'deleted')" }, why: 'R17: the terminated account stays counted as deleted (its row is kept only for the ledger), anonymised label' },
  { table: 'public.admin_entity_registry', action: 'anonymise', match: { user: 'entity_id' }, set: { label: REGISTRY_LABEL, deleted_at: 'coalesce(deleted_at, now())', deleted_reason: "coalesce(deleted_reason, 'deleted')" }, why: 'R17: the person stays counted as deleted, anonymised label (admin_sync_people writes the same after GoTrue)' },
  { table: 'public.admin_entity_registry', action: 'anonymise', match: { account: 'billing_account_id', user: 'owner_user_id' }, set: { label: REGISTRY_LABEL }, why: 'R17: rows that name the account or the person keep their ids under an anonymised label' },
  { table: 'public.admin_account_tags', action: 'erase', match: { user: 'user_id' }, why: "R18: the person's internal/external tag goes with the person" },
  { table: 'public.admin_workspace_overrides', action: 'erase', match: { workspace: ws }, why: 'R18: the per-site "treat as customer" override goes with the site' },
  // 0259 (A7): the customer-facing notices go with the site/account; view-as, amend and re-run rows are
  // the admin's own audit trail (decisions §4: "the grant row is the audit"), ids and reasons only.
  { table: 'public.account_notices', action: 'erase', match: { workspace: ws, account: 'billing_account_id' }, why: '§4/R16: paused/suspended/trial/promo/amend notices shown to the customer go with the customer' },
  { table: 'public.account_notices', action: 'anonymise', match: { user: 'created_by' }, set: { created_by: 'null' }, why: "an erased admin's notices on other customers stay; only their id goes" },
  { table: 'public.view_as_grants', action: 'keep', match: { workspace: ws, user: 'actor_id' }, why: '§4: the view-as grant row IS the audit of an admin looking; ids and reason only' },
  { table: 'public.amend_grants', action: 'keep', match: { workspace: ws, user: 'actor_id' }, why: '§4: the amend grant row is the audit of an admin acting on_behalf_of; ids and reason only' },
  { table: 'public.admin_reruns', action: 'keep', match: { workspace: ws, account: 'billing_account_id', user: 'actor_id' }, why: '§6.3: links a free re-run to its ledger refund row; ids only, the ledger is kept too' },
  { table: 'public.admin_cost_daily', action: 'keep', match: { workspace: ws }, why: '§5: FK-free daily USD cost fact; ids and dollars only' },
  { table: 'public.admin_hourly', action: 'keep', match: { workspace: ws }, why: '§5/Q3: FK-free hourly counts; numbers only' },
  { table: 'public.admin_workspace_lifetime', action: 'keep', match: { workspace: ws }, why: '§5/Q3: lifetime counters, never pruned; numbers only' },
  { table: 'public.payments', action: 'keep', match: { workspace: ws, account: 'billing_account_id' }, why: '§5: revenue record, no cascade by design; Stripe ids and amounts only' },
  { table: 'public.mfa_recovery_codes', action: 'erase', match: { user: 'user_id' }, why: '0296 (H7): the two-step recovery code fingerprints (cascade from auth.users)' },
  { table: 'public.account_usage_fit', action: 'erase', match: { account: 'account_id' }, why: '0268: the 30-day basis of "fits your usage" per billing account; goes with the account' },
  { table: 'public.stripe_money_events', action: 'keep', match: { workspace: ws, account: 'billing_account_id' }, why: 'R13: append-only refund/dispute record; Stripe ids and amounts only' },
  { table: 'public.admin_money_proposals', action: 'keep', match: { workspace: ws, account: 'billing_account_id' }, why: 'R13: what the owner decided on a refund/dispute; ids and amounts only' },
  // Promo and plans (A3, 0255): ledger-like, on the kept account row.
  { table: 'public.allowance_grants', action: 'keep', match: { account: 'billing_account_id', user: 'granted_by' }, why: 'support grants on the kept account (0404); ids and an admin reason only' },
  { table: 'public.reoffer_offered', action: 'keep', match: { account: 'billing_account_id' }, why: 'days the S36b re-offer was shown to the kept account (0442); an id and a day only' },
  { table: 'public.plan_overrides', action: 'keep', match: { account: 'billing_account_id', user: 'actor_user_id' }, why: 'comp/trial history on the kept account; ids only' },
  { table: 'public.promo_redemptions', action: 'keep', match: { account: 'billing_account_id', user: 'actor_user_id' }, why: 'one-per-account redemption record (keeps the code from being redeemed again); ids only' },
  { table: 'public.plan_change_requests', action: 'erase', match: { workspace: 'workspace_id', account: 'billing_account_id', user: 'actor_user_id' }, why: '0270: the downgrade survey holds a note the owner typed; it goes with the site, the account or the person' },
  { table: 'public.promo_codes', action: 'keep', match: { user: 'created_by' }, why: 'codes are platform objects; created_by is an admin id' },
  { table: 'public.admin_pending_actions', action: 'keep', match: { user: 'actor_id' }, why: 'one-time nonces; ids only' },
  // Price books (A4, 0256): which price an account was moved to, and its held notices.
  { table: 'public.price_book_moves', action: 'keep', match: { account: 'billing_account_id' }, why: '0256: contractual price-change record on the kept account; ids, versions and dates only' },
  { table: 'public.price_book_notices', action: 'keep', match: { account: 'billing_account_id' }, why: '0256: notice status per account; no address is stored (it is read at send time)' },
  { table: 'public.price_book_versions', action: 'keep', match: { user: 'created_by' }, why: '0256: price books are platform objects; created_by/published_by are admin ids' },
  // D2 (0302) + D4 (0303, the tables took the materialized views' names): the daily rollups, the writer's
  // watermark and its dirty-day marks. Per-site aggregates and bookkeeping (counts, days); nothing names a person.
  ...['rollup_daily_events', 'rollup_daily_stage_visitors', 'rollup_daily_paths', 'rollup_daily_state', 'rollup_daily_dirty']
    .map((t): TablePlan => ({ table: `public.${t}`, action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY })),
  // K1 (0322): the hourly UTC rollups; K4 part 2 (0324) dropped the daily tables they replaced. Per-site aggregates by hour.
  ...['rollup_hour', 'rollup_session_hour', 'rollup_heat_hour', 'rollup_lcp_day', 'rollup_vitals_day']
    .map((t): TablePlan => ({ table: `public.${t}`, action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY })),
  // CVL-838 (0572): rollup_hour's rows summed into the site's days, their build state and the changed-hour marks.
  ...['rollup_local_day', 'rollup_local_day_state', 'rollup_local_day_dirty']
    .map((t): TablePlan => ({ table: `public.${t}`, action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY })),
  // CVL-994 (0606): the workbench's per-person day rows, their stage rows, the job's marks and its per-site state.
  ...['wb_visitor_day', 'wb_visitor_day_step', 'wb_visitor_day_dirty', 'wb_visitor_day_state']
    .map((t): TablePlan => ({ table: `public.${t}`, action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY })),
  // [removed when published: a note that named a real site or a private business detail]
  { table: 'public.errors_room_snapshot', action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY },
  // 0581 (CVL-863 D): the error lifecycle's workspace 95th percentile; one number per site.
  { table: 'public.error_lifecycle_p95', action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY },
  // 0390 (CVL-388 S17): funnels counted once a day; per-site aggregates by day, nothing names a person.
  { table: 'public.funnel_daily', action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY },
  { table: 'public.funnel_suggestions', action: 'erase', match: { workspace: ws }, why: WORKSPACE_CASCADE_WHY },
  // 0329: the Shopify shop a workspace was installed from; ids and dates only, cascades with the site.
  { table: 'public.shopify_shops', action: 'erase', match: { workspace: ws, user: 'owner_user_id' }, why: '0329: shop domain to workspace map; goes with the site or its owner' },
  { table: 'public.shopify_link_tokens', action: 'erase', match: { workspace: ws, user: 'used_by' }, why: '0365: one-time "Open full Convertlyft" tokens (hashes); go with the site or the person who spent one' },
];
