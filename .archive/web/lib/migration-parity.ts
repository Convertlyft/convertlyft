/**
 * CVL-263 — does production have every migration this repo ships?
 *
 * THE OUTAGE THIS EXISTS FOR, kept verbatim from the desk tool it replaces.
 * 2026-08-18 08:0xZ: a deploy went out after diffing migrations only over the
 * range since the last deploy. CVL-177's `0053` had merged earlier, outside
 * that range, and adds `api_tokens.is_demo`, which token verification reads.
 * Every credentialed request 500'd with `column "is_demo" does not exist` for
 * roughly seven minutes, until a rollback. **A range diff answers "what
 * changed"; a deploy needs "what is missing", and those are not the same
 * question.**
 *
 * WHY THIS FILE EXISTS AND THE DESK SCRIPT DOES NOT. The tool that answered
 * that question lived outside the repository and carried a hand-typed array
 * with the instruction "add a line per migration that ships schema". Nobody
 * did: **8 of 63 migrations were probed**, and the nine merged since it was
 * written were invisible to it — including `0058_connection_custody`, which
 * CVL-15's connect lane reads. Adding nine lines would have fixed exactly one
 * day. The probes here are DERIVED from the migration files, and
 * `366-migration-parity.test.ts` fails when a migration lands that derives
 * none and declares nothing.
 *
 * IT CHECKS OBJECTS, NEVER A TRACKER TABLE. `supabase_migrations` can be
 * written without the DDL having landed — an `apply_migration` that reports
 * success is not proof, and this project has an auth-schema GRANT that
 * returned success and changed nothing.
 *
 * THE NEAR-DUPLICATE, NAMED SO NOBODY MERGES THEM BY ACCIDENT.
 * `204-api-quota.test.ts:356` ("every table this repo creates is RLS-locked")
 * already parses this same directory. It is a different question: that one asks
 * whether the REPO is correct, this one asks whether a DATABASE matches the
 * repo. They are deliberately separate — 204 must stay red on a bad migration
 * even when no database is reachable, and this must stay useful on a database
 * whose repo is fine. Anyone touching either should know the other exists.
 *
 * EVERY PROBE IS SCHEMA-QUALIFIED, and this is not tidiness. Supabase ships
 * `auth`, `storage` and `extensions` schemas alongside `public`, and it has an
 * `auth.sessions` — so `(select relrowsecurity from pg_class where
 * relname='sessions')` matches TWO relations and Postgres answers `more than
 * one row returned by a subquery used as an expression`. That aborts the whole
 * parity query on the one database it exists to be run against. The unqualified
 * `information_schema.columns` and `pg_proc` lookups are the quieter half of the
 * same bug: they do not error, they answer about somebody else's table.
 * `366` asserts every probe names `public` explicitly.
 *
 * READ-ONLY BY CONSTRUCTION. It reads `.sql` files and returns one `select`.
 * It never applies anything, never connects on its own, and
 * `366-migration-parity.test.ts` asserts neither this file nor its script
 * contains a write, mkdir or spawn call.
 *
 * THE LOGIC IS HERE AND NOT IN `scripts/`, for the reason
 * `scripts/contract-canary.ts` writes down after CVL-87: a top-level-await
 * script cannot be imported, so anything decided there is decided where
 * nothing asserts it. Deleting that file's CI-fatal branch once left the whole
 * suite green. `scripts/migration-parity.ts` is glue and holds no decision.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS_DIR = fileURLToPath(
  new URL('../../../supabase/migrations', import.meta.url),
);

export type ProbeKind =
  | 'table'
  | 'absent-table'
  | 'column'
  | 'absent-column'
  | 'function'
  | 'absent-function'
  | 'index'
  | 'absent-index'
  | 'rls'
  | 'view'
  | 'policy'
  | 'extension'
  | 'absent-extension'
  | 'trigger'
  | 'absent-trigger'
  | 'schema'
  | 'privilege'
  | 'constraint'
  | 'function-body'
  // A pg_cron job's command (0216): a row in cron.job, not a catalog object.
  | 'cron'
  // A row a migration writes and code depends on (0307's system admin).
  | 'row';

export interface Probe {
  kind: ProbeKind;
  /** A boolean SQL expression. True means "this migration's effect is present". */
  sql: string;
  /**
   * The OBJECT this probe is about, not the assertion it makes. `create table
   * events` and `drop table events` share the key `table:events` on purpose:
   * resolution is last-writer-wins, so a later drop replaces an earlier create
   * instead of contradicting it.
   */
  target: string;
  /** For an index or a column: the table it belongs to, so a drop takes it too. */
  onTable?: string;
}

export interface MigrationProbes {
  file: string;
  probes: Probe[];
}

/**
 * Migrations whose effect is DATA, not schema, so there is no object to probe.
 *
 * This is a declaration, not a skip: `deriveAll` still lists these files and
 * the report prints them, so "no probe" is something the reader is told rather
 * than something that happens quietly. Silence is the defect this file is
 * about, and an exemption is the easiest place to reintroduce it.
 *
 * `366` asserts every entry here still derives zero probes and still names a
 * file that exists — so an entry cannot outlive its reason.
 */
export const NO_SCHEMA_CLAIM: Record<string, string> = {
  '0006_loyalty_mappings.sql':
    'One INSERT … ON CONFLICT DO NOTHING that seeds two loyalty event mappings. Creates no object; a database missing it has correct schema and two fewer rows.',
  '0032_secret_key_hash.sql':
    'An UPDATE that re-hashes existing workspace secret keys in place, plus a column comment. The column it rewrites is created by 0001 and probed there.',
  '0035_data_floor_utc.sql':
    'Changes an existing column DEFAULT and backfills rows. Deliberately unprobed: the only readable signal is the default expression text, and matching a normalised expression string is a probe that breaks on formatting rather than on drift. Recorded here so the choice is visible rather than absent — if a wrong data_floor is ever seen in a fresh environment, this is the migration to check by hand.',
  '0157_early_access_backfill.sql':
    "One UPDATE that puts workspaces with no plan on file on 'free' with replay and heatmaps on (MVP launch D7). Creates no object; the columns it writes are created by 0041, 0043 and 0131 and probed there.",
  '0389_no_login_links_off.sql':
    'Two UPDATEs that switch off every link that opened without signing in (seo_report_shares.revoked_at set, ask_turns.share_token nulled). Creates no object; the columns are created by their own migrations and probed there.',
  '0368_pricing_v2_briefs_competitors_counts.sql':
    "One UPDATE of pricing_v2_allowances' page_plans and competitors (the owner's 2026-10-17 counts). Creates no object; the table and columns are created by 0348 and probed there.",  '0411_pricing_v2_keyword_caps.sql':
    "One UPDATE of pricing_v2_allowances' keywords (the owner's option A, 2026-10-20). Creates no object; the table and column are created by 0348 and probed there.",
};

/**
 * 0529 (CVL-644, security audit of #1863): every column privilege ask-worker's own role holds — exactly what
 * packages/db/src/ask-runner.ts claimNextStep and settleStep read and write. `table.column:PRIVILEGE`.
 */
const ASK_WORKER_COLUMNS = [
  ...['id', 'turn_id', 'workspace_id', 'step_no', 'kind', 'status', 'priority', 'run_after', 'attempt', 'lease_owner', 'created_at', 'input']
    .map((c) => `ask_steps.${c}:SELECT`),
  ...['turn_id', 'workspace_id', 'step_no', 'kind', 'priority', 'input'].map((c) => `ask_steps.${c}:INSERT`),
  ...['status', 'lease_owner', 'lease_until', 'attempt', 'started_at', 'outcome', 'visible', 'output', 'finished_at']
    .map((c) => `ask_steps.${c}:UPDATE`),
  'ask_turns.id:SELECT', 'ask_turns.run_state:SELECT',
  ...['run_state', 'status', 'run_error'].map((c) => `ask_turns.${c}:UPDATE`),
];
const ASK_WORKER_ARRAY = `array[${ASK_WORKER_COLUMNS.map((e) => `'${e}'`).join(', ')}]`;
/**
 * 0533 (CVL-646, Ask S3): the worker's surface once its own model calls (vendor_calls INSERT, the columns
 * apps/web/vendor-calls.mjs recordVendorCall names) and the turn's answer (ask_turns UPDATE answer) are added to 0529's.
 * 0529 is applied and frozen, so its own probe is untouched; 0533's exact probe retires it (SUPERSEDED_TARGETS).
 */
const ASK_WORKER_0533_COLUMNS = [
  ...ASK_WORKER_COLUMNS,
  ...['workspace_id', 'vendor', 'endpoint', 'feature', 'model_requested', 'model', 'vendor_request_id', 'status',
    'input_tokens', 'output_tokens', 'cost_usd', 'cost_source', 'meta', 'billed_to', 'action_id', 'action_kind']
    .map((c) => `vendor_calls.${c}:INSERT`),
  'ask_turns.answer:UPDATE',
];
const ASK_WORKER_0533_ARRAY = `array[${ASK_WORKER_0533_COLUMNS.map((e) => `'${e}'`).join(', ')}]`;
/**
 * 0544 (CVL-645, Ask S2): the worker also reads ask_steps.lease_until (the claim takes back an expired lease) and keeps
 * write keys in ask_step_writes, on top of 0533's surface (applied). 0529 and 0533 are applied and frozen, so their
 * probes are untouched; 0544's exact probe retires 0533's (SUPERSEDED_TARGETS), as 0533's retired 0529's.
 */
const ASK_WORKER_0544_COLUMNS = [
  ...ASK_WORKER_0533_COLUMNS,
  'ask_steps.lease_until:SELECT',
  ...['turn_id', 'step_no', 'call_no', 'tool', 'attempt'].map((c) => `ask_step_writes.${c}:SELECT`),
  ...['turn_id', 'workspace_id', 'step_no', 'call_no', 'tool', 'attempt'].map((c) => `ask_step_writes.${c}:INSERT`),
];
const ASK_WORKER_0544_ARRAY = `array[${ASK_WORKER_0544_COLUMNS.map((e) => `'${e}'`).join(', ')}]`;
/** 0529 (security re-audit of #1863): the connect pool's ask_steps columns — readSteps, enqueueTurn, cancelTurn. */
const ASK_DASHBOARD_STEP_COLUMNS = [
  ...['turn_id', 'step_no', 'kind', 'status', 'visible', 'created_at', 'finished_at'].map((c) => `${c}:SELECT`),
  ...['turn_id', 'workspace_id', 'step_no', 'kind', 'priority', 'input'].map((c) => `${c}:INSERT`),
  ...['status', 'finished_at'].map((c) => `${c}:UPDATE`),
];
const ASK_DASHBOARD_ARRAY = `array[${ASK_DASHBOARD_STEP_COLUMNS.map((e) => `'${e}'`).join(', ')}]`;
const sqlArray = (xs: string[]) => `array[${xs.map((e) => `'${e}'`).join(', ')}]::text[]`;
const byteOrder = (xs: string[]) => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
/** 0529 (final gate #1): every column grant on ask_steps, as `role:PRIVILEGE:column`, in byte (collate "C") order. */
const ASK_STEPS_COLUMN_ACL = byteOrder([
  ...ASK_WORKER_COLUMNS.filter((e) => e.startsWith('ask_steps.'))
    .map((e) => `cvl_ask_worker:${e.split(':')[1]}:${e.slice('ask_steps.'.length, e.indexOf(':'))}`),
  ...ASK_DASHBOARD_STEP_COLUMNS.map((e) => `cvl_dashboard:${e.split(':')[1]}:${e.split(':')[0]}`),
  'cvl_eraser:SELECT:workspace_id',
]);
/** 0544 (CVL-645): ask_steps' column ACL once the worker also reads lease_until (the claim takes back an expired lease). */
const ASK_STEPS_COLUMN_ACL_0544 = byteOrder([...ASK_STEPS_COLUMN_ACL, 'cvl_ask_worker:SELECT:lease_until']);
/**
 * 0529 (final gate #1): who may read each sensitive column, across every non-superuser role (PUBLIC, default ACLs,
 * membership and predefined roles included). postgres is the owner; pg_read_all_data is Postgres's read-everything
 * role, whose members appear by name.
 */
// Production's members of pg_read_all_data (Orchestrator's read-only check C5, 2026-10-31; postgres is a member too).
const PG_READ_ALL_DATA_MEMBERS = ['supabase_etl_admin', 'supabase_read_only_user'];
const ASK_SENSITIVE_READERS: Array<[string, string, string[]]> = [
  ['ask_turns', 'question', ['cvl_dashboard', 'pg_read_all_data', 'postgres', ...PG_READ_ALL_DATA_MEMBERS]],
  ['ask_turns', 'answer', ['cvl_dashboard', 'pg_read_all_data', 'postgres', ...PG_READ_ALL_DATA_MEMBERS]],
  ['ask_steps', 'input', ['cvl_ask_worker', 'pg_read_all_data', 'postgres', ...PG_READ_ALL_DATA_MEMBERS]],
  ['ask_steps', 'output', ['pg_read_all_data', 'postgres', ...PG_READ_ALL_DATA_MEMBERS]],
];

/**
 * S41 — PROBES A MIGRATION DECLARES, because what it changes is a function's
 * BODY, and no rule here can derive that.
 *
 * `0188` replaces `corpus.forget_class_a`, which `0185` already created. The
 * function rule derives `function:corpus.forget_class_a` from both files, so a
 * production that has `0185` and not `0188` would report `0188` present —
 * the silent gap this module exists to close. The declared probe asks for the
 * one thing only `0188`'s body does (clearing `extraction_outcomes`), with the
 * schema and the name qualified as every derived probe is.
 *
 * Merged into `deriveAll` for that file, so the parity query, the coverage gate
 * and resolution all see it. Its target is its own (`function-body:…`), so it
 * never replaces the existence probe. A later migration that rewrites the same
 * function must declare its own body probe here, and drop this one if the new
 * body no longer contains the marker.
 */
export const DECLARED_PROBES: Record<string, Probe[]> = {
  // 0617 (CVL-1057): grants derive no probe. Ingest's session upsert reads and writes the visit's browser and OS family;
  // the two CHECKs hold the families. A database with no cvl_ingest role (a local one) holds nothing to probe.
  '0617_sessions_entry_browser_os.sql': [
    {
      kind: 'privilege',
      target: 'grant:sessions:cvl_ingest.select+update(entry_browser,entry_os)+checks',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_ingest') or (to_regclass('public.sessions') is not null` +
        ` and has_column_privilege('cvl_ingest', 'public.sessions', 'entry_browser', 'SELECT')` +
        ` and has_column_privilege('cvl_ingest', 'public.sessions', 'entry_browser', 'UPDATE')` +
        ` and has_column_privilege('cvl_ingest', 'public.sessions', 'entry_os', 'SELECT')` +
        ` and has_column_privilege('cvl_ingest', 'public.sessions', 'entry_os', 'UPDATE')` +
        ` and (select count(*) from pg_constraint where conrelid = 'public.sessions'::regclass` +
        ` and conname in ('sessions_entry_browser_family', 'sessions_entry_os_family')) = 2))`,
    },
  ],
  // 0615 (CVL-994 B6): grants derive no probe. The editor login may run the two edit functions, the reader reads the audit
  // lines. A database with no workbench_editor role holds nothing to probe; before 0615 the functions are missing.
  '0615_workbench_edits.sql': [
    {
      kind: 'privilege',
      target: 'grant:workbench_editor.execute(wb_edit_apply,wb_edit_undo)+workbench_reader.select(workbench_edits)',
      sql:
        `(case when to_regprocedure('operator.wb_edit_undo(uuid, text)') is null` +
        ` or to_regprocedure('operator.wb_edit_apply(text, uuid, jsonb, timestamptz, timestamptz, integer, text, text)') is null` +
        ` or to_regclass('operator.workbench_edits') is null` +
        ` or not exists (select 1 from pg_roles where rolname='workbench_editor')` +
        ` or not exists (select 1 from pg_roles where rolname='workbench_reader') then false` +
        ` else has_function_privilege('workbench_editor', 'operator.wb_edit_apply(text, uuid, jsonb, timestamptz, timestamptz, integer, text, text)', 'EXECUTE')` +
        ` and has_function_privilege('workbench_editor', 'operator.wb_edit_undo(uuid, text)', 'EXECUTE')` +
        ` and not has_function_privilege('public', 'operator.wb_edit_apply(text, uuid, jsonb, timestamptz, timestamptz, integer, text, text)', 'EXECUTE')` +
        ` and has_table_privilege('workbench_reader', 'operator.workbench_edits', 'SELECT') end)`,
    },
  ],
  // 0616 (CVL-1049): grants derive no probe. The events lane's came-back UPDATE reads fix_marked_at and writes the issue
  // back to regressed. A database with no cvl_ingest role (a local one) holds nothing to probe.
  '0616_ingest_issue_came_back.sql': [
    {
      kind: 'privilege',
      target: 'grant:issue_groups:cvl_ingest.select(fix_marked_at)+update(status,substatus,resolved_at,fix_*)',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_ingest') or (to_regclass('public.issue_groups') is not null` +
        ` and has_column_privilege('cvl_ingest', 'public.issue_groups', 'fix_marked_at', 'SELECT')` +
        ` and has_column_privilege('cvl_ingest', 'public.issue_groups', 'status', 'UPDATE')` +
        ` and has_column_privilege('cvl_ingest', 'public.issue_groups', 'substatus', 'UPDATE')` +
        ` and has_column_privilege('cvl_ingest', 'public.issue_groups', 'resolved_at', 'UPDATE')` +
        ` and has_column_privilege('cvl_ingest', 'public.issue_groups', 'fix_marked_at', 'UPDATE')` +
        ` and has_column_privilege('cvl_ingest', 'public.issue_groups', 'fix_marker_source', 'UPDATE')` +
        ` and has_column_privilege('cvl_ingest', 'public.issue_groups', 'fix_baseline', 'UPDATE')))`,
    },
  ],
  // 0613 (CVL-994 B4): CREATE OR REPLACE of 0603's event_props derives the same existence probe as 0603, and a grant
  // derives none, so an environment missing 0613 would read present and the workbench's live revenue read would fail
  // there. One probe for the three columns only 0613 appends, one for purchase_stage being a security barrier (a re-run
  // of its CREATE without the option would still leave it existing) and one for the reader's grant on it.
  '0613_workbench_reader_revenue.sql': [
    {
      kind: 'view',
      target: 'view-def:operator.event_props:stage_id+is_internal+visitor_id',
      sql:
        `(select count(*) = 3 from pg_attribute a where a.attrelid = to_regclass('operator.event_props')` +
        ` and a.attname in ('stage_id', 'is_internal', 'visitor_id') and not a.attisdropped)`,
    },
    {
      kind: 'view',
      target: 'view-option:operator.purchase_stage:security_barrier',
      sql:
        `coalesce((select c.relkind = 'v' and 'security_barrier=true' = any(coalesce(c.reloptions, '{}'))` +
        ` and 'security_invoker=false' = any(coalesce(c.reloptions, '{}'))` +
        ` from pg_class c where c.oid = to_regclass('operator.purchase_stage')), false)`,
    },
    {
      // Guarded: has_table_privilege raises on a missing view or role, which would fail the whole parity select.
      kind: 'privilege',
      target: 'grant:purchase_stage:workbench_reader.select',
      sql:
        `(case when to_regclass('operator.purchase_stage') is null` +
        ` or not exists (select 1 from pg_roles where rolname='workbench_reader') then false` +
        ` else has_table_privilege('workbench_reader', 'operator.purchase_stage', 'SELECT') end)`,
    },
  ],
  // 0611 (CVL-1029): a pg_cron job's command is a row of cron.job, which no rule derives. False while a job of the name
  // carries any other call, 0606's included, so an environment missing 0611 does not read present. True where there is
  // nothing to ask: no pg_cron (a local database), or the job not scheduled (wb_visitor_day_off() takes the four out).
  // cron.job is read through query_to_xml, for the reason 0216's probe gives.
  '0611_wb_visitor_day_tick_budget.sql': [
    {
      kind: 'cron',
      target: 'cron:wb_visitor_day_refresh:p_budget_ms=60000',
      sql:
        `case when to_regclass('cron.job') is null then true` +
        ` else query_to_xml('select not exists (select 1 from cron.job where jobname = ''wb_visitor_day_refresh''` +
        ` and command <> ''call public.wb_visitor_day_run(''''tick'''', p_budget_ms => 60000)'') as ok', false, true, '')::text` +
        ` like '%<ok>true</ok>%' end`,
    },
  ],
  // 0610 (CVL-992; owner Q115 (a)): cvl_proto_ro may read seo_brief_judgements (a guarded grant derives no probe).
  '0610_proto_ro_brief_judgements.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_proto_ro:select(seo_brief_judgements)',
      // Guarded: has_table_privilege raises on a missing table, which would fail the whole parity select.
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_proto_ro') or ` +
        `(to_regclass('public.seo_brief_judgements') is not null` +
        ` and has_table_privilege('cvl_proto_ro', 'public.seo_brief_judgements', 'SELECT')))`,
    },
  ],
  // 0618 (CVL-994 C8 S2): cvl_dashboard may read the three visitor-day tables the workbench's reads name (a guarded
  // grant derives no probe). One probe a table, so a missing one is named.
  '0618_cvl_dashboard_reads_wb_visitor_day.sql': ['wb_visitor_day', 'wb_visitor_day_state', 'wb_visitor_day_dirty'].map((t): Probe => ({
    kind: 'privilege',
    target: `grant:cvl_dashboard:select(${t})`,
    // Guarded: has_table_privilege raises on a missing table, which would fail the whole parity select.
    sql:
      `(not exists (select 1 from pg_roles where rolname='cvl_dashboard') or ` +
      `(to_regclass('public.${t}') is not null and has_table_privilege('cvl_dashboard', 'public.${t}', 'SELECT')))`,
  })),
  // 0619 (CVL-994 C7): the lease table of the workbench's reads is the owner's alone. The table and its row security
  // derive their own probes; this one holds what the file took from Supabase's defaults, for the roles that must never
  // hold anything on it. A login of its own for these reads (S6) is not refused here.
  '0619_wb_read_leases.sql': [{
    kind: 'privilege',
    target: 'revoke:wb_read_leases:public,anon,authenticated,service_role,cvl_cron,cvl_dashboard',
    // aclexplode reads the table's own list, so a role that is not there cannot raise; a missing table reads false.
    sql:
      `(to_regclass('public.wb_read_leases') is not null and not exists (select 1 from pg_class c, aclexplode(c.relacl) a ` +
      `left join pg_roles r on r.oid = a.grantee where c.oid = to_regclass('public.wb_read_leases') ` +
      `and (a.grantee = 0 or r.rolname in ('anon', 'authenticated', 'service_role', 'cvl_cron', 'cvl_dashboard'))))`,
  }],
  // 0620 (CVL-1028): cvl_cron may read the workbench's held check (grants and policies in a guarded block derive no
  // probe). One probe each, so a missing one is named; a database without the role or 0615's view holds nothing to probe.
  '0620_cvl_cron_reads_workbench_held.sql': [
    ['grant:cvl_cron:usage(operator)', `has_schema_privilege('cvl_cron', 'operator', 'USAGE')`],
    ['grant:cvl_cron:select(workbench_edit_active)', `has_table_privilege('cvl_cron', 'operator.workbench_edit_active', 'SELECT')`],
    ['grant:cvl_cron:select(workbench_edits.undone_at)', `has_column_privilege('cvl_cron', 'operator.workbench_edits', 'undone_at', 'SELECT')`],
    ['grant:cvl_cron:select(workbench_edit_rows.session_id)', `has_column_privilege('cvl_cron', 'operator.workbench_edit_rows', 'session_id', 'SELECT')`],
    ['policy:workbench_edits_cron', `exists (select 1 from pg_policies where schemaname = 'operator' and tablename = 'workbench_edits' and policyname = 'workbench_edits_cron')`],
    ['policy:workbench_edit_rows_cron', `exists (select 1 from pg_policies where schemaname = 'operator' and tablename = 'workbench_edit_rows' and policyname = 'workbench_edit_rows_cron')`],
  ].map(([target, check]): Probe => ({
    kind: target!.startsWith('policy') ? 'policy' : 'privilege',
    target: target!,
    sql: `(not exists (select 1 from pg_roles where rolname='cvl_cron') or to_regclass('operator.workbench_edit_active') is null or ${check})`,
  })),
  // 0621 (CVL-1066): CREATE OR REPLACE of the run again, so its existence probe is 0606's and reads true without this
  // file. One probe for what only 0621 does: the LOG line of a slow step and the result's slowest. A re-run of 0606 or
  // 0609 puts an old body back: it reads false until 0621 is run again.
  '0621_wb_visitor_day_step_times.sql': [{
    kind: 'function-body',
    target: 'function-body:public.wb_visitor_day_run:step-times',
    sql:
      `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
      ` where n.nspname='public' and p.proname='wb_visitor_day_run'` +
      ` and p.prosrc like '%raise log ''wb_visitor_day step:%' and p.prosrc like '%''slowest'', v_slow%')`,
  }],
  // 0622 (CVL-1028, CVA-281): a CONSTRAINT trigger and a DISABLE TRIGGER, which no rule derives. One probe each, so a
  // missing half is named: the deferrable trigger on, and 0482's switched off (both on would count a flag change twice).
  '0622_workspace_stats_bot_trigger_deferrable.sql': [
    {
      kind: 'trigger',
      target: 'trigger-def:sessions_count_bot_c:deferrable',
      sql:
        `exists (select 1 from pg_trigger t where t.tgname='sessions_count_bot_c' and not t.tgisinternal` +
        ` and t.tgrelid='public.sessions'::regclass and t.tgenabled <> 'D' and t.tgdeferrable and not t.tginitdeferred` +
        ` and pg_get_triggerdef(t.oid) like '%AFTER UPDATE OF likely_bot ON public.sessions%')`,
    },
    {
      kind: 'trigger',
      target: 'trigger-state:sessions_count_bot:disabled',
      sql: `exists (select 1 from pg_trigger t where t.tgname='sessions_count_bot' and t.tgrelid='public.sessions'::regclass and t.tgenabled = 'D')`,
    },
  ],
  // 0623 (CVL-1069): the eleven visitor-day routines are the owner's alone on a hosted project too. Postgres's default
  // rights there hand service_role EXECUTE on every function postgres makes in public (0250 kept that entry) and 0606
  // revoked from PUBLIC only; a REVOKE in a guarded block derives no probe. True where service_role does not exist.
  // CASE, not OR: has_function_privilege raises on a role that is not there. to_regprocedure, not a cast: a routine
  // that is missing reads false here and does not fail the whole parity select.
  '0623_wb_visitor_day_service_role.sql': [{
    kind: 'privilege',
    target: 'revoke:service_role:execute(public.wb_visitor_day_*)',
    sql:
      `(case when not exists (select 1 from pg_roles where rolname='service_role') then true else not exists (` +
      `select 1 from unnest(array['public.wb_visitor_day_check_day(uuid, date)', 'public.wb_visitor_day_claim(uuid, date, date, int)', ` +
      `'public.wb_visitor_day_detector_check(timestamptz)', 'public.wb_visitor_day_fix(uuid, text, date, date, uuid[])', ` +
      `'public.wb_visitor_day_lookups(uuid, date[], uuid[])', 'public.wb_visitor_day_marked(uuid, date, bigint)', ` +
      `'public.wb_visitor_day_off()', 'public.wb_visitor_day_on()', 'public.wb_visitor_day_open(uuid, text, timestamptz)', ` +
      `'public.wb_visitor_day_run(text, timestamptz, jsonb, int, int, int)', 'public.wb_visitor_day_span(date, text)']) s ` +
      `where to_regprocedure(s) is null or has_function_privilege('service_role', to_regprocedure(s), 'EXECUTE')) end)`,
  }],
  // 0625 (workbench pivot, 7 Dec 2026): CREATE OR REPLACE of 0606's wb_visitor_day_fix, so its existence probe is 0606's
  // and reads true without this file. One probe for what only 0625 does: "want" from one pass, not the three-CTE join,
  // the steps half bounded on received_at, and planned per call.
  // A re-run of 0606 puts the old body back: it reads false until 0625 is run again.
  '0625_wb_visitor_day_fix_one_pass.sql': [{
    kind: 'function-body',
    target: 'function-body:public.wb_visitor_day_fix:one-pass',
    sql:
      `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
      ` where n.nspname='public' and p.proname='wb_visitor_day_fix'` +
      ` and p.prosrc like '%first_value(entry_channel_detail) over%' and p.prosrc not like '%from t join f using%' and p.prosrc like '%e.received_at >= (p_lo::timestamp%'` +
      ` and 'plan_cache_mode=force_custom_plan' = any (p.proconfig))`,
  }],
  // 0609 (CVL-1029): CREATE OR REPLACE of a routine 0606 made derives the same existence probe as 0606, and a column grant
  // with its policy derives none, so an environment missing 0609 would read present. One probe each for what only 0609
  // does. A re-run of 0606 puts both old bodies back (and takes the function's setting off): the first two read false.
  '0609_wb_visitor_day_lookup_detector_reader.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.wb_visitor_day_lookups:enable_bitmapscan=off+fence',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='wb_visitor_day_lookups'` +
        ` and 'enable_bitmapscan=off' = any(coalesce(p.proconfig, '{}')) and p.prosrc like '%offset 0) e%')`,
    },
    {
      kind: 'function-body',
      target: 'function-body:public.wb_visitor_day_run:skipped_days',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='wb_visitor_day_run'` +
        ` and p.prosrc like '%skipped_days%' and p.prosrc like '%rollup_daily_dirty%')`,
    },
    {
      // Guarded: has_column_privilege raises on a missing table or role, which would fail the whole parity select.
      kind: 'privilege',
      target: 'grant:wb_visitor_day_dirty:workbench_reader.select(workspace_id,day)+policy',
      sql:
        `(case when to_regclass('public.wb_visitor_day_dirty') is null` +
        ` or not exists (select 1 from pg_roles where rolname='workbench_reader') then false` +
        ` else has_column_privilege('workbench_reader', 'public.wb_visitor_day_dirty', 'workspace_id', 'SELECT')` +
        ` and has_column_privilege('workbench_reader', 'public.wb_visitor_day_dirty', 'day', 'SELECT')` +
        ` and not has_column_privilege('workbench_reader', 'public.wb_visitor_day_dirty', 'id', 'SELECT')` +
        ` and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'wb_visitor_day_dirty'` +
        ` and policyname = 'wb_visitor_day_reader') end)`,
    },
  ],
  // 0608 (CVL-1001): ALTER VIEW ... SET derives no probe. The four 0607 views that leave rows out are security barriers.
  // A re-run of 0607 takes the barrier off again (CREATE OR REPLACE VIEW replaces a view's options) and each view would
  // still exist, so one probe per view reads the option itself.
  '0608_workbench_reader_view_barrier.sql': ['heat_rollup', 'outbound_hour', 'click_targets', 'page_scroll'].map((v) => ({
    kind: 'view' as const,
    target: `view-option:operator.${v}:security_barrier`,
    sql:
      `coalesce((select c.relkind = 'v' and 'security_barrier=true' = any(coalesce(c.reloptions, '{}'))` +
      ` and 'security_invoker=false' = any(coalesce(c.reloptions, '{}'))` +
      ` from pg_class c where c.oid = to_regclass('operator.${v}')), false)`,
  })),
  // 0601 (CVL-839 P1b): grants derive no probe. The ingest lane's merge reads and rewrites rollup_local_day's sketch.
  '0601_ingest_merge_day_rows.sql': [
    {
      kind: 'privilege',
      target: 'grant:rollup_local_day:cvl_ingest.select(workspace_id,grain,hour,zone,ids)+update(ids)',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_ingest') or (to_regclass('public.rollup_local_day') is not null` +
        ` and has_column_privilege('cvl_ingest', 'public.rollup_local_day', 'zone', 'SELECT')` +
        ` and has_column_privilege('cvl_ingest', 'public.rollup_local_day', 'hour', 'SELECT')` +
        ` and has_column_privilege('cvl_ingest', 'public.rollup_local_day', 'ids', 'UPDATE')))`,
    },
  ],
  // 0604 (CVL-984 follow-up): a column grant and a policy derive no probe; without it an environment missing 0604 would read
  // present, and the workbench's live reads (they join visitors) are refused there.
  '0604_workbench_reader_visitors.sql': [
    {
      kind: 'privilege',
      target: 'grant:visitors:workbench_reader.select(id,workspace_id,created_at)+policy',
      sql:
        `(exists (select 1 from pg_roles where rolname='workbench_reader')` +
        ` and has_column_privilege('workbench_reader', 'public.visitors', 'id', 'SELECT')` +
        ` and has_column_privilege('workbench_reader', 'public.visitors', 'workspace_id', 'SELECT')` +
        ` and has_column_privilege('workbench_reader', 'public.visitors', 'created_at', 'SELECT')` +
        ` and not has_column_privilege('workbench_reader', 'public.visitors', 'identified_email', 'SELECT')` +
        ` and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'visitors' and policyname = 'workbench_reader_read'))`,
    },
  ],
  // 0600 (CVL-839 P1b): grants derive no probe; without it an environment missing 0600 would read present, and there the
  // redact job refuses to start (eraserMissing). A database with no cvl_eraser role holds nothing to probe.
  '0600_eraser_rollup_local_day.sql': [
    {
      kind: 'privilege',
      target: 'grant:rollup_local_day:cvl_eraser.select(grain,ids,latest)+update(ids,latest)',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_eraser') or (to_regclass('public.rollup_local_day') is not null` +
        ` and has_column_privilege('cvl_eraser', 'public.rollup_local_day', 'grain', 'SELECT')` +
        ` and has_column_privilege('cvl_eraser', 'public.rollup_local_day', 'ids', 'SELECT')` +
        ` and has_column_privilege('cvl_eraser', 'public.rollup_local_day', 'latest', 'SELECT')` +
        ` and has_column_privilege('cvl_eraser', 'public.rollup_local_day', 'ids', 'UPDATE')` +
        ` and has_column_privilege('cvl_eraser', 'public.rollup_local_day', 'latest', 'UPDATE')))`,
    },
  ],
  // 0599 (CVL-839 P4): grants derive no probe. A database with no cvl_cron role (a local one) holds nothing to probe.
  '0599_gsc_sweep_cron_delete.sql': [
    {
      kind: 'privilege',
      target: 'grant:gsc_page_day+seo_gsc_query_day:cvl_cron.delete',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or (has_table_privilege('cvl_cron', 'public.gsc_page_day', 'DELETE')` +
        ` and has_table_privilege('cvl_cron', 'public.seo_gsc_query_day', 'DELETE')))`,
    },
  ],
  // 0598 (CVL-839 P1a): rollup_hour_mark_day exists since 0572; only 0598's body skips a DELETE run with cvl.rollup_prune on.
  '0598_rollup_prune_keeps_day_rows.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.rollup_hour_mark_day:cvl.rollup_prune',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='rollup_hour_mark_day' and p.prosrc like '%cvl.rollup_prune%')`,
    },
  ],
  // 0588 (CVL-846 S24): the dashboard reads S23's readings and verdict ledger and writes neither. A database with no
  // cvl_dashboard role (a local one) holds nothing to probe; before 0587 the tables are missing and it reads false.
  '0588_verdict_list_dashboard_read.sql': [
    {
      kind: 'privilege',
      target: 'grant:change_readings+loop_verdicts:cvl_dashboard.select-only',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_dashboard') or (to_regclass('public.change_readings') is not null` +
        ` and to_regclass('public.loop_verdicts') is not null` +
        ` and has_table_privilege('cvl_dashboard', 'public.change_readings', 'SELECT')` +
        ` and has_table_privilege('cvl_dashboard', 'public.loop_verdicts', 'SELECT')` +
        ` and not has_table_privilege('cvl_dashboard', 'public.change_readings', 'INSERT,UPDATE,DELETE,TRUNCATE')` +
        ` and not has_table_privilege('cvl_dashboard', 'public.loop_verdicts', 'INSERT,UPDATE,DELETE,TRUNCATE')))`,
    },
  ],
  // 0592 (CVL-910): "What they did" in the AI apps room. The dashboard role runs dashboard.ai_app_calls and still
  // holds nothing on the api_audit table (0211's rule); PUBLIC and the Data API roles cannot run it.
  // Guarded: has_function_privilege raises on a missing function, which would fail the whole parity select before 0592.
  '0592_dashboard_ai_app_calls.sql': [
    {
      kind: 'privilege',
      target: 'grant:dashboard.ai_app_calls:cvl_dashboard-only+api_audit-shut',
      sql:
        `(case when to_regprocedure('dashboard.ai_app_calls(uuid, timestamptz, integer)') is null then false else ` +
        `(not exists (select 1 from pg_roles where rolname='cvl_dashboard')` +
        ` or (has_function_privilege('cvl_dashboard', 'dashboard.ai_app_calls(uuid, timestamptz, integer)', 'EXECUTE')` +
        ` and not has_table_privilege('cvl_dashboard', 'public.api_audit', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')))` +
        ` and not has_function_privilege('public', 'dashboard.ai_app_calls(uuid, timestamptz, integer)', 'EXECUTE')` +
        ` and (not exists (select 1 from pg_roles where rolname='anon')` +
        ` or not has_function_privilege('anon', 'dashboard.ai_app_calls(uuid, timestamptz, integer)', 'EXECUTE'))` +
        ` and (not exists (select 1 from pg_roles where rolname='authenticated')` +
        ` or not has_function_privilege('authenticated', 'dashboard.ai_app_calls(uuid, timestamptz, integer)', 'EXECUTE'))` +
        ` and (not exists (select 1 from pg_roles where rolname='service_role')` +
        ` or not has_function_privilege('service_role', 'dashboard.ai_app_calls(uuid, timestamptz, integer)', 'EXECUTE')) end)`,
    },
  ],
  // 0585 (CVL-872): re-adds 0235's crawl_jobs max_pages check as 1..5000, and the big-crawl count only its owner and
  // cvl_dashboard run.
  // The function itself is derived; grants derive no probe.
  '0585_crawl_cap_5000_big_crawls.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:crawl_jobs_max_pages_check:5000',
      sql: `exists (select 1 from pg_constraint where conname='crawl_jobs_max_pages_check' and conrelid='public.crawl_jobs'::regclass and pg_get_constraintdef(oid) like '%5000%')`,
    },
    {
      kind: 'privilege',
      target: 'grant:cvl_big_crawls_running:cvl_dashboard-only',
      // Guarded: has_function_privilege raises on a missing function, which would fail the whole parity select before 0585.
      sql:
        `(case when to_regprocedure('public.cvl_big_crawls_running()') is null then false else ` +
        `(not exists (select 1 from pg_roles where rolname='cvl_dashboard')` +
        ` or has_function_privilege('cvl_dashboard', 'public.cvl_big_crawls_running()', 'EXECUTE'))` +
        ` and (not exists (select 1 from pg_roles where rolname='anon')` +
        ` or not has_function_privilege('anon', 'public.cvl_big_crawls_running()', 'EXECUTE'))` +
        ` and (not exists (select 1 from pg_roles where rolname='authenticated')` +
        ` or not has_function_privilege('authenticated', 'public.cvl_big_crawls_running()', 'EXECUTE'))` +
        ` and (not exists (select 1 from pg_roles where rolname='service_role')` +
        ` or not has_function_privilege('service_role', 'public.cvl_big_crawls_running()', 'EXECUTE')) end)`,
    },
  ],
  // 0579 (CVL-463 item 27): What to do's cron (cvl_cron) reads the owner's issue marks (seoBlob). Grants derive no probe;
  // without this an environment missing 0579 would read as present.
  '0579_cron_reads_issue_marks.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cvl_cron-issue-marks',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or (has_column_privilege('cvl_cron', 'public.seo_issue_on_purpose', 'issue_id', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.seo_issue_not_a_problem_pages', 'page_url', 'SELECT')` +
        ` and not has_column_privilege('cvl_cron', 'public.seo_issue_on_purpose', 'wrong_report', 'SELECT')` +
        ` and not has_table_privilege('cvl_cron', 'public.seo_issue_not_a_problem_pages', 'INSERT,UPDATE,DELETE')))`,
    },
  ],
  // 0578 (CVL-859): the audit stamp trigger now decides traffic from the token's ask step and creator, and the rollup
  // carries outcome, traffic and the usage sums. Both functions exist without 0578, so each probe asks for what only
  // 0578's body has.
  '0578_mcp_usage_view.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.api_audit_stamp_client:ask_step_id',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='api_audit_stamp_client' and p.prosrc like '%ask_step_id%')`,
    },
    {
      kind: 'function-body',
      target: 'function-body:public.api_audit_rollup:answer_tokens_sum',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='api_audit_rollup' and p.prosrc like '%answer_tokens_sum%')`,
    },
  ],
  // 0566 (CVL-820): 0563's refresh, re-gated: events, websites and audits once per 5-minute bucket. The function
  // exists without 0566, so the probe asks for what only 0566 adds.
  '0566_public_counters_five_minutes.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.admin_refresh_public_counters:date_bin',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='admin_refresh_public_counters' and p.prosrc like '%date_bin(%')`,
    },
  ],
  // 0562 (CVL-779 item 2): owner_source gains 'judged' (our team's grade sets the label), and cvl_admin reads and writes
  // the label's three issue_groups columns, column grants only. A database with no cvl_admin role (a local one) holds no
  // grant to probe.
  '0562_issue_groups_judged_owner.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:issue_groups_owner_source_check:judged',
      sql: `exists (select 1 from pg_constraint where conname='issue_groups_owner_source_check' and pg_get_constraintdef(oid) like '%''judged''%'` +
        ` and pg_get_constraintdef(oid) like '%''owner''%' and pg_get_constraintdef(oid) like '%''jev''%' and pg_get_constraintdef(oid) like '%''rule''%')`,
    },
    {
      kind: 'privilege',
      target: 'grant:issue_groups:cvl_admin.label-columns',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_admin') or (has_column_privilege('cvl_admin', 'public.issue_groups', 'owner', 'UPDATE')` +
        ` and has_column_privilege('cvl_admin', 'public.issue_groups', 'owner_source', 'UPDATE')` +
        ` and has_column_privilege('cvl_admin', 'public.issue_groups', 'owner_reason', 'UPDATE')` +
        ` and has_column_privilege('cvl_admin', 'public.issue_groups', 'owner_source', 'SELECT')` +
        ` and not has_table_privilege('cvl_admin', 'public.issue_groups', 'UPDATE')` +
        ` and not has_column_privilege('cvl_admin', 'public.issue_groups', 'status', 'UPDATE')))`,
    },
  ],
  // 0563 (CVL-787 VS5b): websites and audits on 0561's check, and 0561's refresh that now counts them. Both names
  // exist without 0563, so each probe asks for what only 0563 adds (the two host helpers are new, so derived).
  '0563_public_counters_websites_audits.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:admin_platform_counters_metric_check:audits_public',
      sql: `exists (select 1 from pg_constraint where conname='admin_platform_counters_metric_check' and pg_get_constraintdef(oid) like '%''audits_public''%')`,
    },
    {
      kind: 'function-body',
      target: 'function-body:public.admin_refresh_public_counters:audits_public',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='admin_refresh_public_counters' and p.prosrc like '%audits_public%')`,
    },
  ],
  // 0561 (CVL-787 VS5): the two public metrics on 0257's check, and the lifetime refresh that now reads them once an
  // hour. Both names exist without 0561, so each probe asks for what only 0561 adds (the new function is derived).
  '0561_public_platform_counters.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:admin_platform_counters_metric_check:visits_public',
      sql: `exists (select 1 from pg_constraint where conname='admin_platform_counters_metric_check' and pg_get_constraintdef(oid) like '%''visits_public''%')`,
    },
    {
      kind: 'function-body',
      target: 'function-body:public.admin_refresh_lifetime:admin_refresh_public_counters',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='admin_refresh_lifetime' and p.prosrc like '%admin_refresh_public_counters%')`,
    },
  ],
  // 0549 (CVL-391 #1928): the eraser may count and delete platform_spend_holds by workspace_id (the erase plan's step),
  // and read nothing else of it. A database with no cvl_eraser role (a local one) holds nothing to probe.
  '0549_eraser_platform_spend_holds.sql': [
    {
      kind: 'privilege',
      target: 'grant:platform_spend_holds:cvl_eraser.select-workspace_id+delete',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_eraser') or (has_column_privilege('cvl_eraser', 'public.platform_spend_holds', 'workspace_id', 'SELECT')` +
        ` and has_table_privilege('cvl_eraser', 'public.platform_spend_holds', 'DELETE')` +
        ` and not has_column_privilege('cvl_eraser', 'public.platform_spend_holds', 'usd_max', 'SELECT')))`,
    },
  ],
  // 0539 (CVL-391): the platform hold and its release are definers with an empty search_path, the jobs and the
  // dashboard may call them, and anon, authenticated and service_role may not. A role that does not exist (a local database) holds nothing to probe.
  '0539_platform_spend_holds.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_hold_platform_spend+cvl_release_platform_spend:definer.jobs-only',
      sql:
        `((select bool_and(p.prosecdef and p.proconfig = array['search_path=""']) from pg_proc p` +
        ` where p.oid in ('public.cvl_hold_platform_spend(uuid, numeric, numeric)'::regprocedure, 'public.cvl_release_platform_spend(uuid)'::regprocedure))` +
        ` and (not exists (select 1 from pg_roles where rolname='anon') or (not has_function_privilege('anon', 'public.cvl_hold_platform_spend(uuid, numeric, numeric)', 'EXECUTE') and not has_function_privilege('authenticated', 'public.cvl_hold_platform_spend(uuid, numeric, numeric)', 'EXECUTE')` +
        ` and not has_function_privilege('service_role', 'public.cvl_hold_platform_spend(uuid, numeric, numeric)', 'EXECUTE') and not has_function_privilege('anon', 'public.cvl_release_platform_spend(uuid)', 'EXECUTE') and not has_function_privilege('authenticated', 'public.cvl_release_platform_spend(uuid)', 'EXECUTE') and not has_function_privilege('service_role', 'public.cvl_release_platform_spend(uuid)', 'EXECUTE')))` +
        ` and (not exists (select 1 from pg_roles where rolname='cvl_cron') or (has_function_privilege('cvl_cron', 'public.cvl_hold_platform_spend(uuid, numeric, numeric)', 'EXECUTE')` +
        ` and has_function_privilege('cvl_cron', 'public.cvl_release_platform_spend(uuid)', 'EXECUTE')))` +
        ` and (not exists (select 1 from pg_roles where rolname='cvl_dashboard') or (has_function_privilege('cvl_dashboard', 'public.cvl_hold_platform_spend(uuid, numeric, numeric)', 'EXECUTE')` +
        ` and has_function_privilege('cvl_dashboard', 'public.cvl_release_platform_spend(uuid)', 'EXECUTE'))))`,
    },
  ],
  // 0544 (CVL-645, Ask S2): the worker's whole surface after 0544 (0529's exact probe's SQL: every 0529, 0533 and 0544
  // column held, nothing table-wide, no column outside them), and no API role on the new table.
  '0544_ask_resume_idempotency.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_ask_worker:0544',
      sql:
        `(case when to_regclass('public.ask_step_writes') is null then false` +
        ` when not exists (select 1 from pg_roles where rolname='cvl_ask_worker') then false` +
        ` else (select bool_and(has_column_privilege('cvl_ask_worker', 'public.' || split_part(e, '.', 1),` +
        ` split_part(split_part(e, '.', 2), ':', 1), split_part(e, ':', 2))) from unnest(${ASK_WORKER_0544_ARRAY}) e)` +
        ` and not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace` +
        ` where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f') and not c.relispartition` +
        ` and has_table_privilege('cvl_ask_worker', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))` +
        ` and not exists (select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace` +
        ` cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p` +
        ` where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f') and not c.relispartition` +
        ` and a.attnum > 0 and not a.attisdropped and has_column_privilege('cvl_ask_worker', c.oid, a.attnum, p)` +
        ` and c.relname || '.' || a.attname || ':' || p <> all (${ASK_WORKER_0544_ARRAY})) end)`,
    },
    {
      // ask_steps' whole ACL after 0544, exactly (0529's whole-acl probe over the list with lease_until added).
      kind: 'privilege',
      target: 'grant:ask_steps:whole-acl:0544',
      sql:
        `(case when to_regclass('public.ask_steps') is null then false else` +
        ` (select coalesce(array_agg(g order by g collate "C"), '{}') from (select case when a.grantee = 0 then 'PUBLIC'` +
        ` else pg_get_userbyid(a.grantee) end || ':' || a.privilege_type as g from pg_class c, aclexplode(c.relacl) a` +
        ` where c.oid = to_regclass('public.ask_steps') and a.grantee <> c.relowner) acl) = array['cvl_eraser:DELETE']::text[]` +
        ` and (select coalesce(array_agg(g order by g collate "C"), '{}') from (select pg_get_userbyid(x.grantee) || ':' ||` +
        ` x.privilege_type || ':' || a.attname as g from pg_attribute a, aclexplode(a.attacl) x` +
        ` where a.attrelid = to_regclass('public.ask_steps')) cols) = ${sqlArray(ASK_STEPS_COLUMN_ACL_0544)} end)`,
    },
    {
      kind: 'privilege',
      target: 'grant:api-roles:ask_step_writes:none',
      sql:
        `(case when to_regclass('public.ask_step_writes') is null then false` +
        ` else not exists (select 1 from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role')` +
        ` and (has_table_privilege(r.oid, 'public.ask_step_writes', 'SELECT,INSERT,UPDATE,DELETE')` +
        ` or has_any_column_privilege(r.oid, 'public.ask_step_writes', 'SELECT,INSERT,UPDATE'))) end)`,
    },
  ],
  // 0534 (CVL-648, Ask S4): the column and the four functions derive; no rule derives who may EXECUTE them. This asks
  // that each of the four is SECURITY DEFINER and runnable by cvl_ask_worker and by no other non-superuser role but
  // its owner (PUBLIC, the API roles, cvl_dashboard and cvl_cron included).
  '0534_ask_step_credential.sql': [
    {
      kind: 'privilege',
      target: 'privilege:ask-step-credential:worker-only',
      sql:
        `(case when to_regprocedure('public.ask_mint_step_credential(uuid, text, integer, text, text, text[])') is null` +
        ` or not exists (select 1 from pg_roles where rolname = 'cvl_ask_worker') then false else` +
        ` (select bool_and(p.prosecdef and has_function_privilege('cvl_ask_worker', p.oid, 'EXECUTE')` +
        ` and not exists (select 1 from pg_roles r where not r.rolsuper and r.rolname <> 'cvl_ask_worker' and r.oid <> p.proowner` +
        ` and has_function_privilege(r.oid, p.oid, 'EXECUTE')))` +
        ` from pg_proc p where p.oid in (to_regprocedure('public.ask_step_authority(uuid, text, integer)'),` +
        ` to_regprocedure('public.ask_mint_step_credential(uuid, text, integer, text, text, text[])'),` +
        ` to_regprocedure('public.ask_revoke_step_credential(uuid, text, integer)'),` +
        ` to_regprocedure('public.ask_mark_turn_untrusted(uuid, text, integer)'))) end)`,
    },
  ],
  // 0560 (CVL-770 item 5, S24): the press functions derive as functions; no rule derives who may EXECUTE them. The
  // worker's three run as cvl_ask_worker only; the dashboard's three as cvl_dashboard only; the doors' token check (and
  // the seat helper) by the owner only (both doors connect as postgres). Each SECURITY DEFINER.
  '0560_ask_press_cards.sql': [
    {
      kind: 'privilege',
      target: 'privilege:ask-press:worker-only',
      sql:
        `(case when not exists (select 1 from pg_roles where rolname = 'cvl_ask_worker') then false else` +
        ` (select count(*) = 3 and bool_and(p.prosecdef and has_function_privilege('cvl_ask_worker', p.oid, 'EXECUTE')` +
        ` and not exists (select 1 from pg_roles r where not r.rolsuper and r.rolname <> 'cvl_ask_worker' and r.oid <> p.proowner` +
        ` and has_function_privilege(r.oid, p.oid, 'EXECUTE')))` +
        ` from pg_proc p where p.oid in (to_regprocedure('public.ask_record_press_card(uuid, text, integer, integer, text, jsonb, text, jsonb, text)'),` +
        ` to_regprocedure('public.ask_mint_press_credential(uuid, text, integer, text, text)'),` +
        ` to_regprocedure('public.ask_finish_press(uuid, text, integer, text, text)'))) end)`,
    },
    {
      kind: 'privilege',
      target: 'privilege:ask-press:dashboard-only',
      sql:
        `(case when not exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then false else` +
        ` (select count(*) = 3 and bool_and(p.prosecdef and has_function_privilege('cvl_dashboard', p.oid, 'EXECUTE')` +
        ` and not exists (select 1 from pg_roles r where not r.rolsuper and r.rolname <> 'cvl_dashboard' and r.oid <> p.proowner` +
        ` and has_function_privilege(r.oid, p.oid, 'EXECUTE')))` +
        ` from pg_proc p where p.oid in (to_regprocedure('public.ask_press_card(uuid, uuid, text, text, text)'),` +
        ` to_regprocedure('public.ask_close_conversation(uuid, uuid)'),` +
        ` to_regprocedure('public.ask_close_other_conversations(uuid, uuid, uuid)'))) end)`,
    },
    {
      kind: 'privilege',
      target: 'privilege:ask-press:owner-only',
      sql:
        `(select count(*) = 2 and bool_and(p.prosecdef and not exists (select 1 from pg_roles r where not r.rolsuper and r.oid <> p.proowner` +
        ` and has_function_privilege(r.oid, p.oid, 'EXECUTE')))` +
        ` from pg_proc p where p.oid in (to_regprocedure('public.ask_press_token_check(text, text, text, text)'),` +
        ` to_regprocedure('public.ask_press_seat_ok(uuid, uuid, text)')))`,
    },
    {
      kind: 'function-body',
      target: 'function-body:public.ask_mark_turn_untrusted:stamps_untrusted_at',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='ask_mark_turn_untrusted' and p.prosecdef and p.prosrc like '%untrusted_at = now()%')`,
    },
  ],
  // 0551 (CVL-652, Ask S8): the four admin readers derive as functions; no rule derives who may EXECUTE them. This asks
  // that each is SECURITY DEFINER with a fixed search_path and runnable by cvl_admin and no other non-superuser role but
  // its owner (PUBLIC, the API roles, cvl_dashboard and cvl_cron included).
  '0551_ask_admin_reads.sql': [
    {
      kind: 'privilege',
      target: 'privilege:ask-admin-reads:admin-only',
      sql:
        `(case when not exists (select 1 from pg_roles where rolname = 'cvl_admin') then false else` +
        ` (select count(*) = 4 and bool_and(p.prosecdef and 'search_path=pg_catalog, public' = any(p.proconfig)` +
        ` and has_function_privilege('cvl_admin', p.oid, 'EXECUTE')` +
        ` and not exists (select 1 from pg_roles r where not r.rolsuper and r.rolname <> 'cvl_admin' and r.oid <> p.proowner` +
        ` and has_function_privilege(r.oid, p.oid, 'EXECUTE')))` +
        ` from pg_proc p where p.oid in (to_regprocedure('admin_private.ask_runner_days(timestamptz)'),` +
        ` to_regprocedure('admin_private.ask_runner_routing(timestamptz)'),` +
        ` to_regprocedure('admin_private.ask_runner_turns(timestamptz, integer)'),` +
        ` to_regprocedure('admin_private.ask_turn_trail(uuid)'))) end)`,
    },
  ],
  // 0533 (CVL-646, Ask S3): two column grants derive nothing. The worker holds exactly 0529's and 0533's columns, every
  // one of them, nothing table-wide and nothing else (no read of vendor_calls, the answer or credit_ledger). Same SQL as
  // 0529's exact probe, over the combined list.
  '0533_ask_worker_vendor_calls.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_ask_worker:0533',
      sql:
        `(case when to_regclass('public.ask_steps') is null then false` +
        ` when not exists (select 1 from pg_roles where rolname='cvl_ask_worker') then false` +
        ` else (select bool_and(has_column_privilege('cvl_ask_worker', 'public.' || split_part(e, '.', 1),` +
        ` split_part(split_part(e, '.', 2), ':', 1), split_part(e, ':', 2))) from unnest(${ASK_WORKER_0533_ARRAY}) e)` +
        ` and not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace` +
        ` where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f') and not c.relispartition` +
        ` and has_table_privilege('cvl_ask_worker', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))` +
        ` and not exists (select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace` +
        ` cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p` +
        ` where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f') and not c.relispartition` +
        ` and a.attnum > 0 and not a.attisdropped and has_column_privilege('cvl_ask_worker', c.oid, a.attnum, p)` +
        ` and c.relname || '.' || a.attname || ':' || p <> all (${ASK_WORKER_0533_ARRAY})) end)`,
    },
  ],
  // 0531 (CVL-644 security re-audit #3): is_workspace_member(uuid) off PUBLIC; anon, authenticated, service_role,
  // cvl_shopify, pg_read_all_data and pg_write_all_data keep EXECUTE (each when it exists); and no role RLS applies to
  // (login or not), that can touch a table whose policy calls it, lacks it. A revoke derives nothing, so it is declared.
  '0531_is_workspace_member_off_public.sql': [
    {
      kind: 'privilege',
      target: 'privilege:is_workspace_member:off-public',
      sql:
        `(case when to_regprocedure('public.is_workspace_member(uuid)') is null then false else` +
        ` not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a` +
        ` where p.oid = to_regprocedure('public.is_workspace_member(uuid)') and a.grantee = 0)` +
        ` and (select bool_and(case when not exists (select 1 from pg_roles where rolname = r) then true` +
        ` else has_function_privilege(r, 'public.is_workspace_member(uuid)', 'EXECUTE') end)` +
        ` from unnest(array['anon', 'authenticated', 'service_role', 'cvl_shopify', 'pg_read_all_data', 'pg_write_all_data']) r)` +
        ` and not exists (select 1 from pg_roles r cross join (select distinct c.oid from pg_policy p join pg_class c on c.oid = p.polrelid` +
        ` where coalesce(pg_get_expr(p.polqual, p.polrelid), '') || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') like '%is_workspace_member%') t` +
        // Final gate #3: every role RLS applies to, login or not (SET ROLE and membership reach a NOLOGIN role).
        ` where not r.rolbypassrls and not r.rolsuper` +
        ` and (has_table_privilege(r.oid, t.oid, 'SELECT,INSERT,UPDATE,DELETE') or has_any_column_privilege(r.oid, t.oid, 'SELECT,INSERT,UPDATE'))` +
        ` and not has_function_privilege(r.oid, 'public.is_workspace_member(uuid)', 'EXECUTE')) end)`,
    },
  ],
  // 0529 (CVL-644, Ask S1): the table, columns, index and RLS derive; no rule derives a role or a grant. These ask
  // that the worker's own role exists as built (login, bypassrls, connection limit 4, its two limits) and holds
  // EXACTLY the runner's columns, that cvl_cron holds nothing on Ask's tables, that each other server role holds what
  // the runner uses and no more, and that anon/authenticated hold nothing. CASE, not AND: has_*_privilege raises on a
  // missing table or role, and AND does not short-circuit.
  '0529_ask_steps_turn_runner.sql': [
    {
      kind: 'privilege',
      target: 'grant:anon:ask_steps:none',
      sql:
        `(case when to_regclass('public.ask_steps') is null then false` +
        ` when not exists (select 1 from pg_roles where rolname='anon') then true` +
        ` else not has_table_privilege('anon', 'public.ask_steps', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')` +
        ` and not has_table_privilege('authenticated', 'public.ask_steps', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') end)`,
    },
    {
      // By column (security re-audit #2): every column it needs, nothing table-wide, nothing else on ask_steps.
      kind: 'privilege',
      target: 'grant:cvl_dashboard:ask_steps:exact',
      sql:
        `(case when to_regclass('public.ask_steps') is null then false` +
        ` when not exists (select 1 from pg_roles where rolname='cvl_dashboard') then true` +
        ` else (select bool_and(has_column_privilege('cvl_dashboard', 'public.ask_steps', split_part(e, ':', 1), split_part(e, ':', 2)))` +
        ` from unnest(${ASK_DASHBOARD_ARRAY}) e)` +
        ` and not has_table_privilege('cvl_dashboard', 'public.ask_steps', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')` +
        ` and not exists (select 1 from pg_attribute a cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p` +
        // to_regclass, not ::regclass: a cast is folded at plan time, before the CASE above can short-circuit.
        ` where a.attrelid = to_regclass('public.ask_steps') and a.attnum > 0 and not a.attisdropped` +
        ` and has_column_privilege('cvl_dashboard', a.attrelid, a.attnum, p) and a.attname || ':' || p <> all (${ASK_DASHBOARD_ARRAY})) end)`,
    },
    {
      // Final gate #1: ask_steps' whole ACL — the table ACL holds the owner and cvl_eraser's DELETE, and the column
      // ACLs exactly the three roles' columns. A grant to a role no other probe names makes it false.
      kind: 'privilege',
      target: 'grant:ask_steps:whole-acl',
      sql:
        `(case when to_regclass('public.ask_steps') is null then false else` +
        ` (select coalesce(array_agg(g order by g collate "C"), '{}') from (select case when a.grantee = 0 then 'PUBLIC'` +
        ` else pg_get_userbyid(a.grantee) end || ':' || a.privilege_type as g from pg_class c, aclexplode(c.relacl) a` +
        ` where c.oid = to_regclass('public.ask_steps') and a.grantee <> c.relowner) acl) = array['cvl_eraser:DELETE']::text[]` +
        ` and (select coalesce(array_agg(g order by g collate "C"), '{}') from (select pg_get_userbyid(x.grantee) || ':' ||` +
        ` x.privilege_type || ':' || a.attname as g from pg_attribute a, aclexplode(a.attacl) x` +
        ` where a.attrelid = to_regclass('public.ask_steps')) cols) = ${sqlArray(ASK_STEPS_COLUMN_ACL)} end)`,
    },
    {
      // Final gate #1: every non-superuser role able to read each sensitive column is exactly the intended set.
      kind: 'privilege',
      target: 'privilege:ask_sensitive_columns:readers',
      sql:
        `(case when to_regclass('public.ask_steps') is null then false else ` +
        ASK_SENSITIVE_READERS.map(([t, c, who]) =>
          `(select coalesce(array_agg(rolname::text order by rolname::text collate "C"), '{}') from pg_roles` +
          ` where not rolsuper and has_column_privilege(oid, 'public.${t}', '${c}', 'SELECT'))` +
          ` = (select coalesce(array_agg(w order by w collate "C"), '{}') from unnest(${sqlArray(who)}) w` +
          ` where exists (select 1 from pg_roles where rolname = w and not rolsuper))`).join(' and ') +
        ` end)`,
    },
    {
      // Security re-audit #1: Supabase's default ACL revoked on both Ask tables.
      kind: 'privilege',
      target: 'grant:service_role:ask_steps+ask_turns:none',
      sql:
        `(case when to_regclass('public.ask_steps') is null then false` +
        ` when not exists (select 1 from pg_roles where rolname='service_role') then true` +
        ` else not has_table_privilege('service_role', 'public.ask_steps', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')` +
        ` and not has_any_column_privilege('service_role', 'public.ask_steps', 'SELECT,INSERT,UPDATE,REFERENCES')` +
        ` and not has_table_privilege('service_role', 'public.ask_turns', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')` +
        ` and not has_any_column_privilege('service_role', 'public.ask_turns', 'SELECT,INSERT,UPDATE,REFERENCES') end)`,
    },
    {
      kind: 'privilege',
      target: 'role:cvl_ask_worker',
      sql:
        `exists (select 1 from pg_roles where rolname='cvl_ask_worker' and rolcanlogin and rolbypassrls and rolconnlimit = 4` +
        ` and not rolsuper and not rolcreaterole and not rolcreatedb` +
        ` and 'statement_timeout=8s' = any(rolconfig) and 'idle_in_transaction_session_timeout=15s' = any(rolconfig))`,
    },
    {
      kind: 'privilege',
      target: 'grant:cvl_ask_worker:exact',
      sql:
        `(case when to_regclass('public.ask_steps') is null then false` +
        ` when not exists (select 1 from pg_roles where rolname='cvl_ask_worker') then false` +
        // Every runner column it needs …
        ` else (select bool_and(has_column_privilege('cvl_ask_worker', 'public.' || split_part(e, '.', 1),` +
        ` split_part(split_part(e, '.', 2), ':', 1), split_part(e, ':', 2))) from unnest(${ASK_WORKER_ARRAY}) e)` +
        // … no table-wide privilege on any public relation …
        ` and not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace` +
        ` where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f') and not c.relispartition` +
        ` and has_table_privilege('cvl_ask_worker', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))` +
        // … and no column privilege outside the list, on any public relation.
        ` and not exists (select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace` +
        ` cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p` +
        ` where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f') and not c.relispartition` +
        ` and a.attnum > 0 and not a.attisdropped and has_column_privilege('cvl_ask_worker', c.oid, a.attnum, p)` +
        ` and c.relname || '.' || a.attname || ':' || p <> all (${ASK_WORKER_ARRAY})) end)`,
    },
    {
      kind: 'privilege',
      target: 'grant:cvl_cron:ask_steps+ask_turns:none',
      sql:
        `(case when to_regclass('public.ask_steps') is null then false` +
        ` when not exists (select 1 from pg_attribute where attrelid = 'public.ask_turns'::regclass and attname = 'run_error' and not attisdropped) then false` +
        ` when not exists (select 1 from pg_roles where rolname='cvl_cron') then true` +
        ` else not has_table_privilege('cvl_cron', 'public.ask_steps', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')` +
        ` and not has_any_column_privilege('cvl_cron', 'public.ask_steps', 'SELECT,INSERT,UPDATE,REFERENCES')` +
        ` and not has_table_privilege('cvl_cron', 'public.ask_turns', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')` +
        ` and not has_any_column_privilege('cvl_cron', 'public.ask_turns', 'SELECT,INSERT,UPDATE,REFERENCES') end)`,
    },
    {
      kind: 'privilege',
      target: 'grant:cvl_eraser:ask_steps',
      sql:
        `(case when to_regclass('public.ask_steps') is null then false` +
        ` when not exists (select 1 from pg_roles where rolname='cvl_eraser') then true` +
        ` else has_column_privilege('cvl_eraser', 'public.ask_steps', 'workspace_id', 'SELECT')` +
        ` and has_table_privilege('cvl_eraser', 'public.ask_steps', 'DELETE')` +
        ` and not has_column_privilege('cvl_eraser', 'public.ask_steps', 'output', 'SELECT') end)`,
    },
  ],
  // 0516 (CVL-626): cvl_account_allowances exists without 0516 (0404); the probe asks for the free-build test in its body.
  '0516_brief_versions_free_build.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.cvl_account_allowances:not_free_build',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='cvl_account_allowances' and p.prosecdef and p.prosrc like '%and not b.free_build%')`,
      },
    ],
  // 0527 (CVL-587 S1): sign-up by email joins google and github on signup_attributions' provider check. The check's
  // name exists without 0527 (the google/github one it replaces), so the probe reads the definition: Postgres renders
  // [removed when published: a note that named a real site or a private business detail]
  // Plus the three code checks and the two columns the derived probes do not name (each true on prod 2026-10-31).
  '0527_signup_every_door_affiliate.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:signup_attributions_provider_check:email',
      sql: `exists (select 1 from pg_constraint where conname='signup_attributions_provider_check' and pg_get_constraintdef(oid) like '%''email''%'` +
        ` and pg_get_constraintdef(oid) like '%''google''%' and pg_get_constraintdef(oid) like '%''github''%')`,
    },
    {
      kind: 'constraint',
      target: 'constraint:billing_accounts_affiliate_code_check',
      sql: `exists (select 1 from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname='public' and c.conname='billing_accounts_affiliate_code_check')`,
    },
    {
      kind: 'constraint',
      target: 'constraint:email_verifications_promo_code_check',
      sql: `exists (select 1 from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname='public' and c.conname='email_verifications_promo_code_check')`,
    },
    {
      kind: 'constraint',
      target: 'constraint:email_verifications_affiliate_code_check',
      sql: `exists (select 1 from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname='public' and c.conname='email_verifications_affiliate_code_check')`,
    },
    {
      kind: 'column',
      target: 'column:billing_accounts.affiliate_code_at',
      onTable: 'billing_accounts',
      sql: `exists (select 1 from information_schema.columns where table_schema='public' and table_name='billing_accounts' and column_name='affiliate_code_at')`,
    },
    {
      kind: 'column',
      target: 'column:email_verifications.affiliate_code',
      onTable: 'email_verifications',
      sql: `exists (select 1 from information_schema.columns where table_schema='public' and table_name='email_verifications' and column_name='affiliate_code')`,
    },
  ],
  // 0532 (CVL-691): the old-browser job (cvl_cron) may write sessions.likely_bot, and only it. Its dirty-day marks are
  // probed under 0554, which narrowed them. A role that does not exist (a local database) holds nothing to probe.
  '0532_cron_marks_old_browser_bots.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_cron:sessions.likely_bot.update',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron') or ` +
        `(has_column_privilege('cvl_cron', 'public.sessions', 'likely_bot', 'UPDATE')` +
        ` and not has_table_privilege('cvl_cron', 'public.sessions', 'UPDATE')))`,
    },
  ],
  // 0554 (CVL-691, review of #1878): 0532's dirty-day marks, narrowed. INSERT of the two columns the job writes, never the
  // whole table (0532's `insert, update (marked_at)` gave the whole table: the column list binds to UPDATE only), and
  // UPDATE of marked_at only. This probe replaces 0532's for the dirty marks; the likely_bot one above stays 0532's.
  '0554_cron_dirty_marks_two_columns.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_cron:rollup_daily_dirty.insert(workspace_id,day)+marked_at.update',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron') or ` +
        `(has_column_privilege('cvl_cron', 'public.rollup_daily_dirty', 'workspace_id', 'INSERT')` +
        ` and has_column_privilege('cvl_cron', 'public.rollup_daily_dirty', 'day', 'INSERT')` +
        ` and not has_column_privilege('cvl_cron', 'public.rollup_daily_dirty', 'marked_at', 'INSERT')` +
        ` and not has_table_privilege('cvl_cron', 'public.rollup_daily_dirty', 'INSERT')` +
        ` and has_column_privilege('cvl_cron', 'public.rollup_daily_dirty', 'marked_at', 'UPDATE')` +
        ` and not has_table_privilege('cvl_cron', 'public.rollup_daily_dirty', 'UPDATE')))`,
    },
  ],
  // 0564 (CVL-779): the Jev pass (watch-sweep, cvl_cron) reads the six columns its kind gate counts, not the whole table.
  '0564_cron_reads_jev_grades.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_cron:error_owner_predictions.select(workspace_id,fingerprint,source,predicted,truth,truth_at)',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron') or ` +
        `(has_column_privilege('cvl_cron', 'public.error_owner_predictions', 'workspace_id', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.error_owner_predictions', 'fingerprint', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.error_owner_predictions', 'source', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.error_owner_predictions', 'predicted', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.error_owner_predictions', 'truth', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.error_owner_predictions', 'truth_at', 'SELECT')` +
        ` and not has_column_privilege('cvl_cron', 'public.error_owner_predictions', 'probabilities', 'SELECT')` +
        ` and not has_table_privilege('cvl_cron', 'public.error_owner_predictions', 'SELECT')))`,
    },
  ],
  // 0573 (CVL-846 S42): the kind gate counts a person's grades only, so the Jev pass also reads truth_by (one column more).
  '0573_cron_reads_jev_grader.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_cron:error_owner_predictions.select(truth_by)',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron') or ` +
        `(has_column_privilege('cvl_cron', 'public.error_owner_predictions', 'truth_by', 'SELECT')` +
        ` and not has_column_privilege('cvl_cron', 'public.error_owner_predictions', 'probabilities', 'SELECT')` +
        ` and not has_table_privilege('cvl_cron', 'public.error_owner_predictions', 'SELECT')))`,
    },
  ],
  // 0574 (CVL-846 S1, CVL-626; owner "Grant all three"): cvl_proto_ro reads three more tables, and schema spider's runs.
  '0574_proto_ro_reads_briefs_runs_speed.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_proto_ro:select(seo_brief_versions,spider.runs,seo_speed_items)+usage(spider)',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_proto_ro') or ` +
        `(has_table_privilege('cvl_proto_ro', 'public.seo_brief_versions', 'SELECT')` +
        ` and has_table_privilege('cvl_proto_ro', 'spider.runs', 'SELECT')` +
        ` and has_table_privilege('cvl_proto_ro', 'public.seo_speed_items', 'SELECT')` +
        ` and has_schema_privilege('cvl_proto_ro', 'spider', 'USAGE')` +
        ` and not has_table_privilege('cvl_proto_ro', 'spider.runs', 'INSERT,UPDATE,DELETE')))`,
    },
  ],
  // 0590 (CVL-626; owner "Go A"): cvl_proto_ro may run cvl_platform_day_spend() (the CVL-626 dry run reads it).
  '0590_proto_ro_platform_day_spend.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_proto_ro:execute(cvl_platform_day_spend)',
      // Guarded: has_function_privilege raises on a missing function, which would fail the whole parity select.
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_proto_ro') or ` +
        `(to_regprocedure('public.cvl_platform_day_spend()') is not null` +
        ` and has_function_privilege('cvl_proto_ro', 'public.cvl_platform_day_spend()', 'EXECUTE')))`,
    },
  ],
  // 0575 (CVL-846 S55; owner "Approve, keep errors table off"): cvl_proto_own, the local app's write login, fenced to our
  // [removed when published: a note that named a real site or a private business detail]
  '0575_cvl_proto_own_role.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_proto_own:fenced-writes(todos)+no(error_owner_signatures)',
      sql:
        `(exists (select 1 from pg_roles where rolname='cvl_proto_own' and rolcanlogin and not rolbypassrls and rolconnlimit=12)` +
        ` and has_table_privilege('cvl_proto_own', 'public.todos', 'INSERT')` +
        ` and not has_table_privilege('cvl_proto_own', 'public.error_owner_signatures', 'SELECT')` +
        ` and exists (select 1 from pg_policies where schemaname='public' and tablename='todos'` +
        ` and policyname='cvl_proto_own_write' and roles='{cvl_proto_own}'))`,
    },
  ],
  // 0576 (CVL-654; owner "Grant it"): ask-worker (cvl_ask_worker) holds each model call's worst case on the platform day.
  '0576_ask_worker_holds_platform_spend.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_ask_worker:execute(cvl_hold_platform_spend,cvl_release_platform_spend)',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_ask_worker') or ` +
        `(has_function_privilege('cvl_ask_worker', 'cvl_hold_platform_spend(uuid,numeric,numeric)', 'EXECUTE')` +
        ` and has_function_privilege('cvl_ask_worker', 'cvl_release_platform_spend(uuid)', 'EXECUTE')` +
        ` and not has_table_privilege('cvl_ask_worker', 'public.platform_spend_holds', 'SELECT,INSERT,UPDATE,DELETE')))`,
    },
  ],
  // 0581 (CVL-863 D item 1a): the watch-sweep (cvl_cron) stores each site's error-lifecycle p95; no client role reads it.
  '0581_error_lifecycle_p95.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_cron:error_lifecycle_p95.select+insert+update+no(delete,anon,authenticated)',
      // Guarded: has_table_privilege raises on a missing table, which would fail the whole parity select before 0581.
      sql:
        `(case when to_regclass('public.error_lifecycle_p95') is null then false else ` +
        `(not exists (select 1 from pg_roles where rolname='cvl_cron') or ` +
        `(has_table_privilege('cvl_cron', 'public.error_lifecycle_p95', 'SELECT')` +
        ` and has_table_privilege('cvl_cron', 'public.error_lifecycle_p95', 'INSERT')` +
        ` and has_table_privilege('cvl_cron', 'public.error_lifecycle_p95', 'UPDATE')` +
        ` and not has_table_privilege('cvl_cron', 'public.error_lifecycle_p95', 'DELETE')))` +
        ` and (not exists (select 1 from pg_roles where rolname='anon')` +
        ` or not has_table_privilege('anon', 'public.error_lifecycle_p95', 'SELECT,INSERT,UPDATE,DELETE'))` +
        ` and (not exists (select 1 from pg_roles where rolname='authenticated')` +
        ` or not has_table_privilege('authenticated', 'public.error_lifecycle_p95', 'SELECT,INSERT,UPDATE,DELETE')) end)`,
    },
  ],
  // 0582 (CVL-872 S4c): re-adds 0515's lifecycle kind check with 'audit_ready' (the sweep's audit-ready mail).
  '0582_audit_ready_email.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:lifecycle_email_log_kind_check:audit_ready',
      sql: `exists (select 1 from pg_constraint where conname='lifecycle_email_log_kind_check' and pg_get_constraintdef(oid) like '%''audit_ready''%' and pg_get_constraintdef(oid) like '%''limit_80''%')`,
    },
  ],
  // 0565 (CVL-759): funnel-daily (cvl_cron) reads visits per path from session_paths' three columns, and writes none.
  '0565_cron_reads_session_paths.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_cron:session_paths.select(workspace_id,session_id,path)',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron') or ` +
        `(has_column_privilege('cvl_cron', 'public.session_paths', 'workspace_id', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.session_paths', 'session_id', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.session_paths', 'path', 'SELECT')` +
        ` and not has_table_privilege('cvl_cron', 'public.session_paths', 'INSERT')` +
        ` and not has_table_privilege('cvl_cron', 'public.session_paths', 'UPDATE')` +
        ` and not has_table_privilege('cvl_cron', 'public.session_paths', 'DELETE')))`,
    },
  ],
  // 0568 (CVL-781): the App Store review ask, claimed once per shop.
  '0568_shopify_review_requested.sql': [
    {
      kind: 'column',
      target: 'column:shopify_shops.review_requested_at',
      onTable: 'shopify_shops',
      sql: `exists (select 1 from information_schema.columns where table_schema='public' and table_name='shopify_shops' and column_name='review_requested_at')`,
    },
  ],
  // 0570 (CVL-821): a funnel step matches "address contains" (every saved step) or a section; cvl_cron's main-funnel
  // insert names the new column.
  '0570_funnel_step_section_match.sql': [
    {
      kind: 'column',
      target: 'column:funnel_steps.path_match',
      onTable: 'funnel_steps',
      sql: `exists (select 1 from information_schema.columns where table_schema='public' and table_name='funnel_steps' and column_name='path_match')`,
    },
    {
      kind: 'constraint',
      target: 'constraint:funnel_steps_path_match_check',
      sql: `exists (select 1 from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname='public' and c.conname='funnel_steps_path_match_check')`,
    },
    {
      kind: 'privilege',
      target: 'grant:cvl_cron:funnel_steps.insert(path_match)',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron') or ` +
        `has_column_privilege('cvl_cron', 'public.funnel_steps', 'path_match', 'INSERT'))`,
    },
  ],
  // 0558 (Q102): a Shopify install's workspace is inserted with its account skip rules, so the app's role may name
  // tracker_config in that INSERT, and may never UPDATE it (a site's rules, swaps and capture flags stay the owner's).
  '0558_shopify_install_skip_account.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_shopify:workspaces.tracker_config.insert-only',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_shopify') or ` +
        `(has_column_privilege('cvl_shopify', 'public.workspaces', 'tracker_config', 'INSERT')` +
        ` and not has_column_privilege('cvl_shopify', 'public.workspaces', 'tracker_config', 'UPDATE')` +
        ` and not has_table_privilege('cvl_shopify', 'public.workspaces', 'INSERT')` +
        ` and not has_table_privilege('cvl_shopify', 'public.workspaces', 'UPDATE')))`,
    },
  ],
  // 0499 (CVL-540): the free scan costs nothing. Both functions exist without 0499 (0331), so each probe asks for
  // the free_scan test in its body: the meter's early return, and the pages-used sum that leaves free scans out.
  '0499_crawl_jobs_free_scan.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.cvl_meter_crawl_job_pages:free_scan_return',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='cvl_meter_crawl_job_pages' and p.prosecdef and p.prosrc like '%if new.free_scan then%')`,
    },
    {
      kind: 'function-body',
      target: 'function-body:public.cvl_account_pages_used:not_free_scan',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='cvl_account_pages_used' and p.prosecdef and p.prosrc like '%and not j.free_scan%')`,
    },
  ],
  // 0478 (CVL-462 row 17): the trigger and function names derive; this pins that the body ends BOTH grant kinds.
  '0478_admin_revoke_ends_grants.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.admin_users_revoked_end_grants:ends-both',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='admin_users_revoked_end_grants' and not p.prosecdef` +
        ` and p.prosrc like '%update public.view_as_grants set ended_at%' and p.prosrc like '%update public.amend_grants set ended_at%')`,
    },
  ],
  // 0496 (CVL-461 S7): the newest-full-crawls function, redefined to keep a non-default port in a site's host. The
  // function exists since 0494, so the probe asks for the new port rule in its body.
  '0496_crawl_run_newest_full_ports.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.cvl_crawl_run_newest_full:default-ports-only',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='cvl_crawl_run_newest_full' and p.prosrc like '%:(80|443)$%')`,
    },
  ],
  // 0485 (CVL-506): the refund type on 0254's check, the debit that names its call, the metering trigger that stamps
  // it, and the buckets that fold a refund into its spend. Each name exists without 0485, so each probe asks for it.
  '0485_failed_plan_refund.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:credit_ledger_entry_type_check:refund',
      sql: `exists (select 1 from pg_constraint where conname='credit_ledger_entry_type_check' and pg_get_constraintdef(oid) like '%''refund''%')`,
    },
    {
      kind: 'function-body',
      target: 'function-body:public.cvl_post_metered_spend:vendor_call_id',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='cvl_post_metered_spend' and p.prosrc like '%vendor_call_id%')`,
    },
    {
      kind: 'function-body',
      target: 'function-body:public.vendor_calls_meter_credits:stamps_call',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='vendor_calls_meter_credits' and p.prosrc like '%new.feature, new.id%')`,
    },
    {
      kind: 'function-body',
      target: 'function-body:public.cvl_credit_buckets:folds_refund',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='cvl_credit_buckets' and p.prosrc like '%refund_of%')`,
    },
  ],
  // 0520 (CVL-626 B3): re-adds 0477's jev_floors kind check under the same name with the brief kinds added; the name
  // alone is true without 0520, so the probe asks for a brief kind in the definition.
  '0520_brief_judgements.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:jev_floors_kind_check:brief_kinds',
      sql: `exists (select 1 from pg_constraint where conname='jev_floors_kind_check' and pg_get_constraintdef(oid) like '%''brief:blank''%')`,
    },
    {
      kind: 'index',
      target: 'index-valid:seo_brief_judgements_once',
      sql:
        `coalesce((select x.indisvalid and x.indisunique from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='seo_brief_judgements_once'), false)`,
    },
  ],
  // 0406 (CVL-388 emails): re-adds 0081's status check under the same name with 'skipped_nothing_new'
  // added; the name alone is true without 0406, so the probe asks for the new status in the definition.
  '0406_digest_skipped_nothing_new.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:digest_email_log_status_check:skipped_nothing_new',
      sql: `exists (select 1 from pg_constraint where conname='digest_email_log_status_check' and pg_get_constraintdef(oid) like '%''skipped_nothing_new''%')`,
    },
  ],
  // 0497 (CVL-519 S7c): re-adds 0391's email_prefs category check and 0394's email_log one under the same names with
  // 'site_reviews' added; the names alone are true without 0497, so each probe asks for the new kind in the definition.
  '0497_email_prefs_site_reviews.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:email_prefs_category_check:site_reviews',
      sql: `exists (select 1 from pg_constraint where conname='email_prefs_category_check' and pg_get_constraintdef(oid) like '%''site_reviews''%' and pg_get_constraintdef(oid) like '%''getting_started''%')`,
    },
    {
      kind: 'constraint',
      target: 'constraint-def:email_log_category_check:site_reviews',
      sql: `exists (select 1 from pg_constraint where conname='email_log_category_check' and pg_get_constraintdef(oid) like '%''site_reviews''%' and pg_get_constraintdef(oid) like '%''account''%')`,
    },
  ],
  // 0525 (CVL-582 S17c): re-adds 0501's erase_owed kind check under the same name with 'events_cold' (a shopper erase
  // owed on the cold archive); the name alone is true without 0525, so the probe asks for the new kind; and the rollup
  // writer's read of the registry (cvl_cron).
  '0525_events_archive_reads_and_cold_erase.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:erase_owed_kind_check:events_cold',
      sql: `exists (select 1 from pg_constraint where conname='erase_owed_kind_check' and pg_get_constraintdef(oid) like '%''events_cold''%' and pg_get_constraintdef(oid) like '%''auth_user''%')`,
    },
    {
      kind: 'privilege',
      target: 'grant:cvl_cron:events_archive_months.state',
      sql: `(not exists (select 1 from pg_roles where rolname='cvl_cron') or has_column_privilege('cvl_cron', 'public.events_archive_months', 'state', 'SELECT'))`,
    },
  ],
  // 0509 (CVL-600): re-adds 0280's swap_experiments stop_reason check under the same name with 'superseded' added; the
  // name alone is true without 0509, so the probe asks for the new code in the definition.
  '0509_stop_s35_wall_experiment.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:swap_experiments_stop_reason_check:superseded',
      sql: `exists (select 1 from pg_constraint where conname='swap_experiments_stop_reason_check' and pg_get_constraintdef(oid) like '%''superseded''%' and pg_get_constraintdef(oid) like '%''guardrail_errors''%')`,
    },
  ],
  // 0418 (CVL-388 S39): re-adds 0319's notifications kind check under the same name with 'limit' added.
  '0418_limit_alerts.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:notifications_kind_check:limit',
      sql: `exists (select 1 from pg_constraint where conname='notifications_kind_check' and pg_get_constraintdef(oid) like '%''limit''%' and pg_get_constraintdef(oid) like '%''funnel''%')`,
    },
  ],
  // 0417 (CVL-388 S37): re-adds 0350's lifecycle kind check under the same name with the three trial kinds.
  '0417_trial_emails.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:lifecycle_email_log_kind_check:trial_ended',
      sql: `exists (select 1 from pg_constraint where conname='lifecycle_email_log_kind_check' and pg_get_constraintdef(oid) like '%''trial_midway''%' and pg_get_constraintdef(oid) like '%''trial_ending''%' and pg_get_constraintdef(oid) like '%''trial_ended''%' and pg_get_constraintdef(oid) like '%''step_down_hint''%')`,
    },
  ],
  // 0427 (CVL-388 S37 follow-up): re-adds 0417's lifecycle kind check with 'trial_reoffer'.
  '0427_trial_reoffer_email.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:lifecycle_email_log_kind_check:trial_reoffer',
      sql: `exists (select 1 from pg_constraint where conname='lifecycle_email_log_kind_check' and pg_get_constraintdef(oid) like '%''trial_reoffer''%' and pg_get_constraintdef(oid) like '%''trial_ended''%')`,
    },
  ],
  // 0515 (CVL-592 S8): re-adds 0511's lifecycle kind check with 'limit_80'; cvl_cron reads billing_accounts.suspended_at.
  '0515_limit_80_email.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:lifecycle_email_log_kind_check:limit_80',
      sql: `exists (select 1 from pg_constraint where conname='lifecycle_email_log_kind_check' and pg_get_constraintdef(oid) like '%''limit_80''%' and pg_get_constraintdef(oid) like '%''monthly_limit_needed''%')`,
    },
    {
      kind: 'privilege',
      target: 'grant:cvl_cron:billing_accounts.suspended_at',
      sql: `(not exists (select 1 from pg_roles where rolname='cvl_cron') or has_column_privilege('cvl_cron', 'public.billing_accounts', 'suspended_at', 'SELECT'))`,
    },
  ],
  // 0511 (CVL-588 S7): re-adds 0427's lifecycle kind check with 'monthly_limit_needed'; cvl_cron reads the auto-scale
  // columns; the plan-change marker carries a monthly limit (numeric(10,2), as auto_scale_cap_usd).
  '0511_monthly_limit_email.sql': [
    {
      kind: 'column',
      target: 'column-shape:billing_accounts.plan_change_limit',
      onTable: 'billing_accounts',
      sql:
        `(select count(*) = 2 from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace` +
        ` where n.nspname='public' and c.relname='billing_accounts' and a.attname in ('plan_change_limit','plan_change_limit_was')` +
        ` and not a.attisdropped and format_type(a.atttypid, a.atttypmod) = 'numeric(10,2)')`,
    },
    {
      kind: 'constraint',
      target: 'constraint-def:lifecycle_email_log_kind_check:monthly_limit_needed',
      sql: `exists (select 1 from pg_constraint where conname='lifecycle_email_log_kind_check' and pg_get_constraintdef(oid) like '%''monthly_limit_needed''%' and pg_get_constraintdef(oid) like '%''trial_reoffer''%')`,
    },
    {
      kind: 'privilege',
      target: 'grant:cvl_cron:billing_accounts.auto_scale_columns',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron') or ` +
        `(select bool_and(has_column_privilege('cvl_cron', 'public.billing_accounts', c, 'SELECT')) from unnest(array[` +
        `'auto_scale_cap_usd','stripe_customer_id','pending_plan','stripe_schedule_id','auto_scaled_at','auto_scaled_from']) c))`,
    },
  ],
  // 0402: re-adds 0036's status check under the same name with 'skipped' added; the name alone is true without
  // 0402, so the probe asks for the new status in the definition.
  '0402_operator_runs_skipped.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:operator_runs_status_check:skipped',
      sql: `exists (select 1 from pg_constraint where conname='operator_runs_status_check' and pg_get_constraintdef(oid) like '%''skipped''%')`,
    },
  ],
  // 0401 (CVL-388): the default-name trigger's body (the trigger and function names derive; this pins what it does).
  '0401_default_name_is_site.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.workspaces_default_name_is_site:My workspace',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='workspaces_default_name_is_site' and not p.prosecdef` +
        ` and p.prosrc like '%new.name = ''My workspace''%' and p.prosrc like '%new.name := host%')`,
    },
    // 0401 re-creates admin_registry_workspace_upsert under 0257's name, so existence alone would pass without it:
    // its definition must be the insert path only, the update path must carry the WHEN, and the default-name
    // trigger must fire on a site change (#1060 PRE-PASS).
    {
      kind: 'trigger',
      target: 'trigger-def:admin_registry_workspace_upsert:insert-only',
      sql:
        `exists (select 1 from pg_trigger t where t.tgname='admin_registry_workspace_upsert' and not t.tgisinternal` +
        ` and t.tgrelid='public.workspaces'::regclass and pg_get_triggerdef(t.oid) like '%AFTER INSERT ON public.workspaces FOR EACH ROW%')`,
    },
    {
      kind: 'trigger',
      target: 'trigger-def:admin_registry_workspace_update:when-name-or-billing',
      sql:
        `exists (select 1 from pg_trigger t where t.tgname='admin_registry_workspace_update' and not t.tgisinternal` +
        ` and t.tgrelid='public.workspaces'::regclass and pg_get_triggerdef(t.oid) like '%AFTER UPDATE ON public.workspaces%'` +
        ` and pg_get_triggerdef(t.oid) like '%old.name IS DISTINCT FROM new.name%'` +
        ` and pg_get_triggerdef(t.oid) like '%old.billing_account_id IS DISTINCT FROM new.billing_account_id%')`,
    },
    {
      kind: 'trigger',
      target: 'trigger-def:workspaces_default_name_is_site_trg:insert-or-site',
      sql:
        `exists (select 1 from pg_trigger t where t.tgname='workspaces_default_name_is_site_trg' and not t.tgisinternal` +
        ` and t.tgrelid='public.workspaces'::regclass and pg_get_triggerdef(t.oid) like '%BEFORE INSERT OR UPDATE OF site_url ON public.workspaces%')`,
    },
  ],
  // 0455 (CVL-446): published_via's check is added in a do-block, which the derived rule does not read.
  // 0465 (CVL-461 S48): re-adds 0179's family check under the same name with Bing's and the AI crawlers' families.
  '0465_seo_log_bot_families.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:seo_log_hits_daily_family_check:bingbot',
      sql: `exists (select 1 from pg_constraint where conname='seo_log_hits_daily_family_check' and conrelid='public.seo_log_hits_daily'::regclass and pg_get_constraintdef(oid) like '%''bingbot''%' and pg_get_constraintdef(oid) like '%''claudebot''%' and pg_get_constraintdef(oid) like '%''googlebot''%')`,
    },
  ],
  '0455_seo_draft_published.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:seo_drafts_published_via_check:manual-crawl',
      sql: `exists (select 1 from pg_constraint where conname='seo_drafts_published_via_check' and conrelid='public.seo_drafts'::regclass and pg_get_constraintdef(oid) like '%''manual''%' and pg_get_constraintdef(oid) like '%''crawl''%')`,
    },
  ],
  // 0449 (CVL-442 S3) rewrites 0269's cvl_events_partition_attach: a partition detached before 0449 takes the new
  // column before it is attached. The column itself is probed by the derived rule.
  '0449_events_first_touch_from_visitor.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.cvl_events_partition_attach:first_touch_from_visitor',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='cvl_events_partition_attach' and p.prosrc like '%first_touch_from_visitor%')`,
    },
  ],
  // 0370 (CVL-340) rewrites workspace_stats_count_session (0210 created it) to count visits only.
  '0370_sessions_is_visit_and_labels.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.workspace_stats_count_session:is_visit',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='workspace_stats_count_session' and p.prosrc like '%is_visit%')`,
    },
  ],
  // 0482 (CVL-498) rewrites it again to leave likely bots out, as Home does (the trigger probe is derived).
  '0482_workspace_stats_no_bots.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.workspace_stats_count_session:likely_bot',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='workspace_stats_count_session' and p.prosrc like '%not new.likely_bot%')`,
    },
  ],
  // 0483 (CVL-504) rewrites is_internal_account (0257) so an @convertlyft.example account is internal.
  '0483_internal_convertlyft_email.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.is_internal_account:convertlyft_domain',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='is_internal_account' and p.prosrc like '%''convertlyft.example''%')`,
    },
  ],
  '0188_corpus_forget_rule_outcomes.sql': [
    {
      kind: 'function-body',
      target: 'function-body:corpus.forget_class_a:extraction_outcomes',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='corpus' and p.proname='forget_class_a' and p.prosrc like '%extraction_outcomes%')`,
    },
  ],
  // 0205 drops a NOT NULL that 0106 never set and comments the column; no rule
  // derives either. Nullability alone is true without 0205, so the probe also
  // asks for 0205's own column comment.
  '0205_seo_audit_runs_pages_on_crawler.sql': [
    {
      kind: 'column',
      target: 'column-comment:seo_audit_runs.pages',
      onTable: 'seo_audit_runs',
      sql:
        `coalesce((select a.attnotnull = false and col_description(a.attrelid, a.attnum) like 'S50:%'` +
        ` from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace` +
        ` where n.nspname='public' and c.relname='seo_audit_runs' and a.attname='pages'), false)`,
    },
  ],
  // 0208 is built out of band (ON ONLY parent, CONCURRENTLY per partition,
  // ATTACH). The derived probe asks only that the name exists, which the ON
  // ONLY step alone satisfies while the index is still INVALID — a parent with
  // partitions not yet attached. This asks for the finished index.
  '0208_events_v2_live_recent_index.sql': [
    {
      kind: 'index',
      target: 'index-valid:idx_events_v2_live_recent',
      sql:
        `coalesce((select x.indisvalid from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='idx_events_v2_live_recent'), false)`,
    },
  ],
  // 0218 is built out of band like 0208, so the gate asks for the finished index too.
  '0218_events_v2_own_visits_index.sql': [
    {
      kind: 'index',
      target: 'index-valid:idx_events_v2_own_visits',
      sql:
        `coalesce((select x.indisvalid from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='idx_events_v2_own_visits'), false)`,
    },
  ],
  // 0422 (CVL-388 S40) only grants cvl_admin columns; no rule derives a grant. The probe asks for one column of
  // each table the Trials & limits read uses.
  // 0442 (CVL-388 S40): the re-offer's shown days and admin's rank cost by depth; both new.
  '0442_reoffer_offered_deep_rank_cost.sql': [
    { kind: 'table', target: 'table:public.reoffer_offered', sql: `to_regclass('public.reoffer_offered') is not null` },
    {
      kind: 'function',
      target: 'function:admin_private.rank_cost_by_depth(timestamptz,timestamptz)',
      sql: `to_regprocedure('admin_private.rank_cost_by_depth(timestamptz,timestamptz)') is not null`,
    },
  ],
  // 0451 (CVL-448): rewrites cvl_spend_block (0245/0255/0259) without the 'credits' branch. The function exists
  // without 0451, so the probe asks that its body no longer answers 'credits' and still answers 'suspended'.
  // 0445 (CVL-462 row 5): the column must be boolean, not null, default false — a nullable or untyped column
  // would read as "trusted" for rows written before it, which is the wrong way round for nothing.
  '0445_agent_memory_untrusted.sql': [
    {
      kind: 'column',
      target: 'column-shape:agent_memory.untrusted',
      onTable: 'agent_memory',
      sql:
        `coalesce((select a.attnotnull and format_type(a.atttypid, a.atttypmod) = 'boolean' and pg_get_expr(d.adbin, d.adrelid) = 'false'` +
        ` from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace` +
        ` left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum` +
        ` where n.nspname='public' and c.relname='agent_memory' and a.attname='untrusted' and not a.attisdropped), false)`,
    },
  ],
  // 0503 (CVL-519): boolean, not null, default false, as 0445. A nullable column would make `NOT w.site_reviews_off`
  // NULL for every site, so the schedule would queue no review and the email send none.
  '0503_workspaces_site_reviews_off.sql': [
    {
      kind: 'column',
      target: 'column-shape:workspaces.site_reviews_off',
      onTable: 'workspaces',
      sql:
        `coalesce((select a.attnotnull and format_type(a.atttypid, a.atttypmod) = 'boolean' and pg_get_expr(d.adbin, d.adrelid) = 'false'` +
        ` from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace` +
        ` left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum` +
        ` where n.nspname='public' and c.relname='workspaces' and a.attname='site_reviews_off' and not a.attisdropped), false)`,
    },
  ],
  '0451_spend_block_no_credits.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.cvl_spend_block:no-credits',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='cvl_spend_block' and p.prosrc not like '%''credits''%'` +
        ` and p.prosrc like '%''suspended''%')`,
      },
    ],
  // 0457 (CVL-448): admin clears a held plan change through one function; cvl_admin reads the marker, writes none of it.
  '0457_admin_clear_plan_change_hold.sql': [
    {
      kind: 'function',
      target: 'function:admin_private.clear_plan_change_hold(uuid,bigint)',
      sql: `to_regprocedure('admin_private.clear_plan_change_hold(uuid,bigint)') is not null`,
    },
    {
      kind: 'privilege',
      target: 'grant:cvl_admin:clear_plan_change_hold',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_admin') or (` +
        `has_column_privilege('cvl_admin', 'public.billing_accounts', 'plan_change_held_since', 'SELECT')` +
        ` and has_column_privilege('cvl_admin', 'public.billing_accounts', 'plan_change_to', 'SELECT')` +
        ` and has_column_privilege('cvl_admin', 'public.billing_accounts', 'pending_plan', 'SELECT')` +
        ` and has_column_privilege('cvl_admin', 'public.billing_accounts', 'pending_plan_visits', 'SELECT')` +
        ` and not has_column_privilege('cvl_admin', 'public.billing_accounts', 'plan_change_to', 'UPDATE')` +
        // CASE, not AND: has_function_privilege raises on a missing function, and AND does not short-circuit.
        ` and case when to_regprocedure('admin_private.clear_plan_change_hold(uuid,bigint)') is null then false` +
        ` else has_function_privilege('cvl_admin', 'admin_private.clear_plan_change_hold(uuid,bigint)', 'EXECUTE') end))`,
    },
  ],
  '0422_admin_trial_reads.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_admin:trial_reads',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_admin') or (` +
        `has_column_privilege('cvl_admin', 'public.lifecycle_email_log', 'claimed_at', 'SELECT')` +
        ` and has_column_privilege('cvl_admin', 'public.stripe_events', 'received_at', 'SELECT')` +
        ` and has_column_privilege('cvl_admin', 'public.account_usage_month', 'visits', 'SELECT')))`,
    },
  ],
  // 0502 (CVL-519) only grants cvl_dashboard the agency card's columns; no rule derives a grant. The probe asks for
  // the card's columns and that the proof token is still not one of them.
  '0502_seo_white_label_review_read.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_dashboard:seo_white_label_card',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_dashboard') or (` +
        `has_column_privilege('cvl_dashboard', 'public.seo_white_label', 'workspace_id', 'SELECT')` +
        ` and has_column_privilege('cvl_dashboard', 'public.seo_white_label', 'name', 'SELECT')` +
        ` and has_column_privilege('cvl_dashboard', 'public.seo_white_label', 'accent_color', 'SELECT')` +
        ` and not has_column_privilege('cvl_dashboard', 'public.seo_white_label', 'pending_token', 'SELECT')))`,
    },
  ],
  // 0241 only grants, guarded on cvl_local_ro existing; no rule derives a grant. The
  // probe asks that the role can replace the GSC query snapshot (INSERT and DELETE). CVL-388 S24 (0377) renamed
  // the table seo_gsc_queries_snapshot (a rename keeps its grants); seo_gsc_queries is now a view.
  '0241_gsc_queries_capture_grant.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_cron:seo_gsc_queries',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron') or (` +
        `has_table_privilege('cvl_cron', 'public.seo_gsc_queries_snapshot', 'INSERT') and has_table_privilege('cvl_cron', 'public.seo_gsc_queries_snapshot', 'DELETE')))`,
    },
  ],
  // 0470 (CVL-461 S49) only grants SELECT on the two server-log tables to cvl_dashboard (the MCP door's logs read).
  '0470_cvl_dashboard_seo_logs_read.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_dashboard:seo_log_tables',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_dashboard') or (` +
        ['seo_log_coverage', 'seo_log_hits_daily'].map((t) => `has_table_privilege('cvl_dashboard', 'public.${t}', 'SELECT')`).join(' and ') +
        `))`,
    },
  ],
  // 0488 (CVL-515 S2) — the spider's phone layout: the column derives; the version row does not.
  '0488_spider_phone_layout.sql': [
    {
      kind: 'row',
      target: 'row:spider.schema_version:38',
      sql: `exists (select 1 from spider.schema_version where version = 38 and name = 'phone-layout')`,
    },
  ],
  // 0475 (CVL-461 S41) — the spider's run summaries: the tables derive; the version row, RLS and grants do not.
  '0475_spider_run_summaries.sql': [
    {
      kind: 'row',
      target: 'row:spider.schema_version:37',
      sql: `exists (select 1 from spider.schema_version where version = 37 and name = 'run-summaries')`,
    },
    {
      kind: 'rls',
      target: 'rls:spider.run_summaries',
      sql: ['run_summaries', 'run_issue_summaries']
        .map((t) => `coalesce((select c.relrowsecurity from pg_class c where c.oid = to_regclass('spider.${t}')), false)`).join(' and '),
    },
    {
      kind: 'privilege',
      target: 'grant:spider_hot+cvl_eraser:run_summaries',
      sql:
        `(not exists (select 1 from pg_roles where rolname='spider_hot') or (` +
        ['run_summaries', 'run_issue_summaries'].flatMap((t) => ['SELECT', 'INSERT', 'UPDATE', 'DELETE']
          .map((p) => `has_table_privilege('spider_hot', 'spider.${t}', '${p}')`)).join(' and ') +
        `)) and (not exists (select 1 from pg_roles where rolname='cvl_eraser') or has_column_privilege('cvl_eraser', 'spider.run_summaries', 'tenant', 'SELECT'))`,
    },
    {
      kind: 'privilege',
      target: 'revoke:anon:run_summaries',
      sql:
        `(not exists (select 1 from pg_roles where rolname='anon') or not (` +
        ['run_summaries', 'run_issue_summaries'].flatMap((t) => ['anon', 'authenticated']
          .map((r) => `has_table_privilege('${r}', 'spider.${t}', 'SELECT')`)).join(' or ') +
        `))`,
    },
  ],
  // 0240 only grants, inside a block guarded on the role existing; no rule derives a
  // grant. The probe asks that cvl_dashboard can read every room table it was given.
  '0240_seo_room_dashboard_grants.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_dashboard:seo_room_tables',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_dashboard') or (` +
        ['seo_keyword_page_map', 'seo_keyword_enrichment', 'seo_competitor_scores', 'seo_flow_keyword_pool', 'seo_opportunities', 'seo_briefs', 'seo_drafts', 'seo_flow_runs', 'seo_serp_checks']
          .map((t) => `has_table_privilege('cvl_dashboard', 'public.${t}', 'SELECT')`).join(' and ') +
        `))`,
    },
  ],
  // 0211 creates a ROLE, which no rule here derives. Kind `privilege`, like the
  // revoke probes: a role is cluster-wide, so there is no schema to name.
  '0211_cvl_dashboard_role.sql': [
    {
      kind: 'privilege',
      target: 'role:cvl_dashboard',
      sql:
        `exists (select 1 from pg_roles where rolname='cvl_dashboard' and rolcanlogin and rolbypassrls` +
        ` and 'statement_timeout=8s' = any(rolconfig))`,
    },
  ],
  // 0212's grants (D3: dashboard reads, writer writes); re-running 0211/0203 drops them silently.
  '0212_rollups.sql': [
    {
      kind: 'privilege',
      target: 'privilege:rollup-grants',
      sql:
        `(select bool_and(case when to_regclass('public.' || t) is null then false else` +
        ` (not exists (select 1 from pg_roles where rolname='cvl_dashboard')` +
        ` or (has_table_privilege('cvl_dashboard', 'public.' || t, 'SELECT')` +
        ` and not has_table_privilege('cvl_dashboard', 'public.' || t, 'INSERT,UPDATE,DELETE')))` +
        ` and (not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or (has_table_privilege('cvl_cron', 'public.' || t, 'SELECT') and has_table_privilege('cvl_cron', 'public.' || t, 'INSERT')` +
        ` and has_table_privilege('cvl_cron', 'public.' || t, 'UPDATE') and has_table_privilege('cvl_cron', 'public.' || t, 'DELETE'))) end)` +
        // 0324 (K4 part 2) dropped rollup_session_day and rollup_day; its drops are their absence probes.
        ` from unnest(array['rollup_state']) t)`,
    },
  ],
  // 0324 rewrote admin_backfill_reporting() (0257) onto rollup_hour: ask for the body only it has.
  '0324_drop_daily_rollups.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.admin_backfill_reporting:rollup_hour',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='admin_backfill_reporting' and p.prosrc like '%from rollup_hour d%')`,
    },
  ],
  // 0213's BRIN is built CONCURRENTLY out of band, which can leave it INVALID: ask for a valid one.
  '0213_heatmap_points_received_brin.sql': [
    {
      kind: 'index',
      target: 'index-valid:idx_heatmap_points_received_brin',
      sql:
        `coalesce((select x.indisvalid from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='idx_heatmap_points_received_brin'), false)`,
    },
  ],
  // 0580 (CVL-863 A4) is built out of band like 0450 (the night build, then the file): ask for the finished index.
  '0580_heatmap_points_ws_occurred_cover.sql': [
    {
      kind: 'index',
      target: 'index-valid:idx_heatmap_points_ws_occurred_cover',
      sql:
        `coalesce((select x.indisvalid from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='idx_heatmap_points_ws_occurred_cover'), false)`,
    },
  ],
  // 0593 (CVL-838) is built out of band like 0580 (the hand CONCURRENTLY build, then the file): ask for the finished index.
  '0593_sessions_google_organic_index.sql': [
    {
      kind: 'index',
      target: 'index-valid:idx_sessions_google_organic',
      sql:
        `coalesce((select x.indisvalid from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='idx_sessions_google_organic'), false)`,
    },
  ],
  // 0216 closes what the anon key reached. The RLS flags and function revokes derive; these are
  // the three claims no rule reads: the table grants, every events_v2 partition (including the
  // ones pg_partman makes after 0216 — an open one blocks the deploy), and the job that locks them.
  '0216_lock_anon_exposed_tables.sql': [
    {
      kind: 'privilege',
      target: 'privilege:api-roles-off-0216-tables',
      sql:
        `(select bool_and(case when to_regclass('public.' || t) is null then false else` +
        ` (case when not exists (select 1 from pg_roles where rolname='anon') then true` +
        ` else not has_table_privilege('anon', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') end)` +
        ` and (case when not exists (select 1 from pg_roles where rolname='authenticated') then true` +
        ` else not has_table_privilege('authenticated', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') end) end)` +
        ` from unnest(array['oauth_clients', 'oauth_authorization_codes', 'seo_ai_policy_ack']) t)`,
    },
    {
      kind: 'privilege',
      target: 'privilege:events_v2-partitions-locked',
      sql:
        `not exists (select 1 from pg_inherits i join pg_class c on c.oid = i.inhrelid` +
        ` where i.inhparent = to_regclass('public.events_v2') and (not c.relrowsecurity` +
        ` or exists (select 1 from aclexplode(c.relacl) a where a.grantee = 0` +
        ` or a.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated')))))`,
    },
    {
      // True where partman is absent. cron.job is read through query_to_xml, which parses its query
      // only when the CASE reaches it: a plain `from cron.job` fails at PARSE time on a database
      // without pg_cron and takes the whole parity query down with it (370 measured exactly that).
      kind: 'cron',
      target: 'cron:partman-maintenance',
      sql:
        `(to_regprocedure('partman.run_maintenance(text,boolean,boolean)') is null` +
        ` or (to_regprocedure('public.run_partman_maintenance()') is not null` +
        ` and case when to_regclass('cron.job') is null then false` +
        ` else query_to_xml('select exists (select 1 from cron.job where jobname = ''partman-maintenance''` +
        ` and active and command = ''select public.run_partman_maintenance()'') as ok', false, true, '')::text` +
        ` like '%<ok>true</ok>%' end))`,
    },
  ],
  // 0542 (CVL-462 c1) creates the role cvl_ingest and grants it the heatmap lane by column; no rule derives a role or
  // a grant. CASE, not AND: has_*_privilege raises on a role that does not exist yet.
  '0542_cvl_ingest_role.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cvl-ingest-heatmap',
      sql:
        `case when exists (select 1 from pg_roles where rolname='cvl_ingest' and rolcanlogin and rolbypassrls and not rolsuper)` +
        ` then has_table_privilege('cvl_ingest', 'public.heatmap_points', 'INSERT')` +
        ` and has_column_privilege('cvl_ingest', 'public.heatmap_site_day', 'points', 'UPDATE')` +
        ` and not has_table_privilege('cvl_ingest', 'public.workspaces', 'SELECT') else false end`,
    },
  ],
  // 0543 (CVL-462 c2) is grants alone: cvl_ingest's rec1 lane, by column. No rule derives one.
  '0543_cvl_ingest_rec1.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cvl-ingest-rec1',
      sql:
        `case when exists (select 1 from pg_roles where rolname='cvl_ingest')` +
        ` then has_table_privilege('cvl_ingest', 'public.replay_recordings', 'INSERT')` +
        ` and has_column_privilege('cvl_ingest', 'public.replay_recordings', 'upload_count', 'UPDATE')` +
        ` and has_column_privilege('cvl_ingest', 'public.replay_blobs', 'last_ref_at', 'UPDATE')` +
        ` and not has_column_privilege('cvl_ingest', 'public.replay_recordings', 'object_path', 'SELECT') else false end`,
    },
  ],
  // 0545 (CVL-462 c3) is grants alone: cvl_ingest's events lane, by column (funnels too, ctid included). No rule derives one.
  '0545_cvl_ingest_events.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cvl-ingest-events',
      sql:
        `case when exists (select 1 from pg_roles where rolname='cvl_ingest')` +
        ` then has_table_privilege('cvl_ingest', 'public.events_v2', 'INSERT')` +
        ` and has_column_privilege('cvl_ingest', 'public.sessions', 'last_at', 'UPDATE')` +
        ` and has_column_privilege('cvl_ingest', 'public.issue_groups', 'event_count', 'UPDATE')` +
        ` and has_column_privilege('cvl_ingest', 'public.funnels', 'ctid', 'SELECT')` +
        ` and not has_column_privilege('cvl_ingest', 'public.events_v2', 'workspace_id', 'UPDATE') else false end`,
    },
  ],
  // 0277 is a grant alone: lifecycle-email reads credit_ledger.action (after #583). No rule derives one.
  '0277_credit_ledger_action_grant.sql': [
    {
      kind: 'privilege',
      target: 'privilege:credit-ledger-action-cron-select',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or has_column_privilege('cvl_cron', 'public.credit_ledger', 'action', 'SELECT'))`,
    },
  ],
  // 0356 is a grant alone: the V5 billing sweep (cvl_dashboard pool) reads lifecycle_email_log. No rule derives one.
  '0356_auto_scale_dashboard_reads_email_log.sql': [
    {
      kind: 'privilege',
      target: 'privilege:auto-scale-dashboard-email-log-select',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_dashboard')` +
        ` or has_table_privilege('cvl_dashboard', 'public.lifecycle_email_log', 'SELECT'))`,
    },
  ],
  // 0379 is grants alone: What to do (CVL-388 S9) reads and marks the to-dos as cvl_dashboard. No rule derives one.
  '0379_todos_dashboard_grants.sql': [
    {
      kind: 'privilege',
      target: 'privilege:todos-dashboard',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_dashboard')` +
        ` or (has_table_privilege('cvl_dashboard', 'public.todos', 'SELECT, UPDATE')` +
        ` and has_table_privilege('cvl_dashboard', 'public.todo_sources', 'SELECT')` +
        ` and has_table_privilege('cvl_dashboard', 'public.todo_source_checks', 'SELECT')))`,
    },
  ],
  // 0364 is grants and a policy alone: the Shopify app home reads its own workspace's events and funnel stages. No rule derives one.
  '0364_shopify_app_kpis.sql': [
    {
      kind: 'privilege',
      target: 'privilege:shopify-app-kpis-select',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_shopify')` +
        ` or (has_table_privilege('cvl_shopify', 'public.events_v2', 'SELECT')` +
        ` and has_table_privilege('cvl_shopify', 'public.stages', 'SELECT')` +
        ` and exists (select 1 from pg_policies where schemaname='public' and tablename='stages' and policyname='cvl_shopify_own')))`,
    },
  ],
  // 0291 is a grant alone: the weekly insight job reads workspace_stats. No rule derives one.
  '0291_insight_cron_workspace_stats.sql': [
    {
      kind: 'privilege',
      target: 'privilege:insight-cron-workspace-stats-select',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or has_table_privilege('cvl_cron', 'public.workspace_stats', 'SELECT'))`,
    },
  ],
  // 0290 (F10) is a grant alone: the nightly sweep's DELETE on heatmap points. No rule derives one.
  '0290_heatmap_points_retention.sql': [
    {
      kind: 'privilege',
      target: 'privilege:heatmap-points-sweep-delete',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or has_table_privilege('cvl_cron', 'public.heatmap_points', 'DELETE'))`,
    },
  ],
  // 0312 is a grant alone: lifecycle-email's price-notice step (PR #622) as cvl_cron. No rule derives one.
  '0312_cron_price_notice_grants.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cron-price-notice-grants',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or (has_column_privilege('cvl_cron', 'public.price_book_notices', 'status', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.price_book_notices', 'email_log_resend_id', 'UPDATE')` +
        ` and has_column_privilege('cvl_cron', 'public.price_book_moves', 'to_visits', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.price_book_versions', 'notice_days', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.price_book_plans', 'event_retention_months', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.plan_tiers', 'rank', 'SELECT')` +
        ` and has_function_privilege('cvl_cron', 'public.cvl_price_book_accounts()', 'EXECUTE')))`,
    },
  ],
  // 0309 (Q38) is a grant alone: the admin two-step reset deletes recovery codes. No rule derives one.
  '0309_admin_mfa_reset_grant.sql': [
    {
      kind: 'privilege',
      target: 'privilege:admin-mfa-recovery-codes-delete',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_admin')` +
        ` or (has_table_privilege('cvl_admin', 'public.mfa_recovery_codes', 'DELETE')` +
        ` and has_column_privilege('cvl_admin', 'public.mfa_recovery_codes', 'user_id', 'SELECT')))`,
    },
  ],
  // 0342 is a grant alone: the crons write their sends into ops_alert_fires. No rule derives one.
  '0342_cron_records_ops_fires.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cron-ops-fires-insert',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or has_table_privilege('cvl_cron', 'public.ops_alert_fires', 'INSERT'))`,
    },
  ],
  // 0352 is a grant alone: ingest-canary (cvl_cron) reads job_runs. No rule derives one.
  '0352_cron_reads_job_runs.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cron-job-runs-select',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or has_table_privilege('cvl_cron', 'public.job_runs', 'SELECT'))`,
    },
  ],
  // 0300 renames the crons' role. Until it is applied every cvl_cron probe above reads true by its
  // guard, so this is the one that says the rename has not happened yet.
  '0300_rename_cvl_local_ro_to_cvl_cron.sql': [
    {
      kind: 'privilege',
      target: 'role:cvl_cron-renamed',
      sql:
        `(exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` and not exists (select 1 from pg_roles where rolname='cvl_local_ro'))`,
    },
  ],
  // 0307 writes the system admin the quiet-account eraser acts as (GDPR_SYSTEM_ACTOR_ID). Its columns,
  // function and trigger derive; the row does not, and without it every automatic erase is refused.
  '0307_gdpr_system_actor.sql': [
    {
      kind: 'row',
      target: 'row:admin_users:system-actor',
      sql:
        `exists (select 1 from public.admin_users where user_id = '50bddba6-e05f-4d83-8982-c52f6e20d1bf'` +
        ` and email = 'system@convertlyft.example' and role = 'super_admin' and is_system and revoked_at is null)`,
    },
  ],
  // 0373 (CVL-384 S3): replay_blobs derives its table, index and RLS probes; the eraser grant does not.
  // The eraser deletes rows by workspace and reads nothing else (gdpr-eraser.ts eraserGrants).
  '0373_replay_blobs.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cvl_eraser-replay_blobs',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_eraser')` +
        ` or (has_table_privilege('cvl_eraser', 'public.replay_blobs', 'DELETE')` +
        ` and has_column_privilege('cvl_eraser', 'public.replay_blobs', 'workspace_id', 'SELECT')` +
        ` and not has_column_privilege('cvl_eraser', 'public.replay_blobs', 'hash', 'SELECT')))`,
    },
  ],
  // 0376 (CVL-388 S2): re-adds 0330's constraint under the same name with a longer list. The name alone
  // is true without 0376, so the probe asks for one of the new kinds in the definition.
  '0376_vendor_call_action_kinds.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:vendor_calls_action_kind_chk:ask-guide',
      sql: `exists (select 1 from pg_constraint where conname='vendor_calls_action_kind_chk' and pg_get_constraintdef(oid) like '%ask-guide%')`,
    },
  ],
  // 0385 (CVL-388 S10): home_tile_prefs holds 3 or 4 tiles. The table and the check's name exist without 0385
  // (0273's exactly-3 check), so the probe reads the definition: Postgres renders `between 3 and 4` as
  // [removed when published: a note that named a real site or a private business detail]
  '0385_home_tiles_four.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:home_tile_prefs_tiles_check:3-4',
      sql: `exists (select 1 from pg_constraint where conname='home_tile_prefs_tiles_check' and pg_get_constraintdef(oid) like '%cardinality(tiles) <= 4%')`,
    },
  ],
  // 0377 (CVL-388 S2): rewrites cvl_account_allowances (0358) so only Ready briefs count. The function's
  // existence is true without 0377, so the probe asks that its body no longer counts in-flight briefs.
  '0377_brief_allowance_ready_only.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.cvl_account_allowances:ready-only',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='cvl_account_allowances' and p.prosrc not like '%''crawling''%')`,
    },
  ],
  // 0404 (CVL-388 S-A): support grants. The table and the display function are new; cvl_account_allowances
  // exists without 0404, so its probe asks that the body adds allowance_grants.
  '0404_allowance_grants.sql': [
    { kind: 'table', target: 'table:public.allowance_grants', sql: `to_regclass('public.allowance_grants') is not null` },
    {
      kind: 'function',
      target: 'function:public.cvl_account_allowance_grants(uuid)',
      sql: `to_regprocedure('public.cvl_account_allowance_grants(uuid)') is not null`,
    },
    {
      kind: 'function-body',
      target: 'function-body:public.cvl_account_allowances:grants',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='cvl_account_allowances' and p.prosrc like '%allowance_grants%')`,
    },
  ],
  // 0408 (CVL-388): credit_ledger_append_only (0254) now also keeps account_grant fixed. The function exists
  // without 0408, so the probe asks that its body names the new column.
  '0408_credit_ledger_account_grant.sql': [
    {
      kind: 'function-body',
      target: 'function-body:public.credit_ledger_append_only:account_grant',
      sql:
        `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
        ` where n.nspname='public' and p.proname='credit_ledger_append_only' and p.prosrc like '%account_grant%')`,
    },
  ],
  // 0409 (CVL-388 S0c-4): the truth helper's read-only role. The probe samples what it must hold (a truth table, the
  // read-only role setting) and what it must never hold (events_v2, a write, a workspace secret column). The full
  // surface is pinned by packages/db/tests/cvl-truth-ro-0409.test.ts.
  '0409_cvl_truth_ro_role.sql': [
    {
      kind: 'privilege',
      target: 'role:cvl_truth_ro',
      sql:
        `exists (select 1 from pg_roles where rolname='cvl_truth_ro' and rolcanlogin and rolbypassrls and not rolsuper and not rolcreaterole` +
        ` and 'default_transaction_read_only=on' = any(rolconfig) and 'statement_timeout=8s' = any(rolconfig))`,
    },
    {
      kind: 'privilege',
      target: 'privilege:cvl_truth_ro-read-only-surface',
      sql:
        `has_table_privilege('cvl_truth_ro','public.sessions','SELECT') and has_table_privilege('cvl_truth_ro','public.todos','SELECT')` +
        ` and not has_table_privilege('cvl_truth_ro','public.events_v2','SELECT') and not has_table_privilege('cvl_truth_ro','public.sessions','INSERT')` +
        ` and has_column_privilege('cvl_truth_ro','public.workspaces','report_timezone','SELECT')` +
        ` and not has_column_privilege('cvl_truth_ro','public.workspaces','public_key','SELECT')`,
    },
  ],
  // 0493 (CVL-535, owner OK 2026-10-27): the truth role may read seo_audit_runs, and nothing more on it.
  '0493_cvl_truth_ro_seo_audit_runs.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cvl_truth_ro-seo-audit-runs',
      sql:
        `has_table_privilege('cvl_truth_ro','public.seo_audit_runs','SELECT')` +
        ` and not has_table_privilege('cvl_truth_ro','public.seo_audit_runs','DELETE')` +
        ` and not has_table_privilege('cvl_truth_ro','public.seo_audit_runs','INSERT')`,
    },
  ],
  // 0413 (CVL-388 S25b/S26): the SEO room's pool reads Search Console searches (a security_invoker view and the two
  // tables under it) and URL inspections, read only. A deploy that lands before 0413 is refused here instead of the
  // Overview's moves read failing in prod.
  '0413_dashboard_reads_gsc_queries.sql': [
    {
      kind: 'privilege',
      target: 'grant:cvl_dashboard:gsc_queries_read',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_dashboard') or (` +
        ['seo_gsc_queries', 'seo_gsc_query_day', 'seo_gsc_queries_snapshot', 'gsc_url_inspections']
          .map((t) => `has_table_privilege('cvl_dashboard', 'public.${t}', 'SELECT') and not has_table_privilege('cvl_dashboard', 'public.${t}', 'INSERT,UPDATE,DELETE')`).join(' and ') +
        `))`,
    },
  ],
  // 0421 (CVL-388 S5): re-adds 8 page-type CHECKs (0311/0317/0319/0326/0387) under their names with 'search'. Each name
  // exists without 0421, so each probe asks for 'search' in the definition.
  '0421_page_type_search.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:page_types_type_check:search',
      sql: `exists (select 1 from pg_constraint where conname='page_types_type_check' and pg_get_constraintdef(oid) like '%''search''%')`,
    },
    {
      kind: 'constraint',
      target: 'constraint-def:page_types_candidates_check:search',
      sql: `exists (select 1 from pg_constraint where conname='page_types_candidates_check' and pg_get_constraintdef(oid) like '%''search''%')`,
    },
    {
      kind: 'constraint',
      target: 'constraint-def:page_type_eval_pages_label_a_check:search',
      sql: `exists (select 1 from pg_constraint where conname='page_type_eval_pages_label_a_check' and pg_get_constraintdef(oid) like '%''search''%')`,
    },
    {
      kind: 'constraint',
      target: 'constraint-def:page_type_eval_pages_label_b_check:search',
      sql: `exists (select 1 from pg_constraint where conname='page_type_eval_pages_label_b_check' and pg_get_constraintdef(oid) like '%''search''%')`,
    },
    {
      kind: 'constraint',
      target: 'constraint-def:page_type_eval_pages_label_owner_check:search',
      sql: `exists (select 1 from pg_constraint where conname='page_type_eval_pages_label_owner_check' and pg_get_constraintdef(oid) like '%''search''%')`,
    },
    {
      kind: 'constraint',
      target: 'constraint-def:page_type_rules_type_check:search',
      sql: `exists (select 1 from pg_constraint where conname='page_type_rules_type_check' and pg_get_constraintdef(oid) like '%''search''%')`,
    },
    {
      kind: 'constraint',
      target: 'constraint-def:page_type_custom_parent_check:search',
      sql: `exists (select 1 from pg_constraint where conname='page_type_custom_parent_check' and pg_get_constraintdef(oid) like '%''search''%')`,
    },
    {
      kind: 'constraint',
      target: 'constraint-def:funnel_steps_page_type_check:search',
      sql: `exists (select 1 from pg_constraint where conname='funnel_steps_page_type_check' and pg_get_constraintdef(oid) like '%''search''%')`,
    },
  ],
  // 0425 (CVL-388 R-S6-02): the GDPR role rewrites rollup_hour's slow-load samples. Grants derive no probe.
  '0425_eraser_rollup_hour_samples.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cvl_eraser-rollup-hour-latest',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_eraser')` +
        ` or (has_column_privilege('cvl_eraser', 'public.rollup_hour', 'latest', 'UPDATE')` +
        ` and has_column_privilege('cvl_eraser', 'public.rollup_hour', 'hour', 'SELECT')` +
        ` and not has_column_privilege('cvl_eraser', 'public.rollup_hour', 'n', 'UPDATE')))`,
    },
  ],
  // 0591 (CVL-888): the GDPR role rewrites the summary tables' sketches (`ids`) on a shopper's redact. Grants derive no
  // probe; without this an environment missing 0591 would read as present, and there the eraser refuses to start.
  '0591_eraser_rollup_sketch_ids.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cvl_eraser-rollup-sketch-ids',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_eraser')` +
        ` or (has_column_privilege('cvl_eraser', 'public.rollup_hour', 'ids', 'SELECT')` +
        ` and has_column_privilege('cvl_eraser', 'public.rollup_hour', 'ids', 'UPDATE')` +
        ` and has_column_privilege('cvl_eraser', 'public.rollup_session_hour', 'ids', 'SELECT')` +
        ` and has_column_privilege('cvl_eraser', 'public.rollup_session_hour', 'ids', 'UPDATE')` +
        ` and not has_column_privilege('cvl_eraser', 'public.rollup_hour', 'n', 'UPDATE')` +
        ` and not has_column_privilege('cvl_eraser', 'public.rollup_session_hour', 'sessions', 'UPDATE')))`,
    },
  ],
  // 0383 (CVL-388 S3): re-adds 0239's status check under the same name with 'waiting'. The name is
  // true without 0383, so the probe asks for the new status in the definition.
  '0383_seo_flow_run_waiting.sql': [
    {
      kind: 'constraint',
      target: 'constraint-def:seo_flow_runs_status_check:waiting',
      sql: `exists (select 1 from pg_constraint where conname='seo_flow_runs_status_check' and pg_get_constraintdef(oid) like '%''waiting''%')`,
    },
  ],
  // 0474 (CVL-482 Slice 2): the crawl poll runs as cvl_cron (Railway seo-google-facts); it writes the checklist ticks
  // and publishes shipped drafts (#1461's publishShippedDrafts, refused before this grant). Grants derive no probe.
  '0474_seo_brief_checks.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cvl_cron-brief-checks-and-publish',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or (has_column_privilege('cvl_cron', 'public.seo_drafts', 'confirmed_at', 'UPDATE')` +
        ` and has_column_privilege('cvl_cron', 'public.seo_drafts', 'status', 'UPDATE')` +
        ` and has_column_privilege('cvl_cron', 'public.seo_drafts', 'published_url', 'UPDATE')` +
        ` and has_table_privilege('cvl_cron', 'public.seo_brief_checks', 'INSERT')` +
        ` and not has_table_privilege('cvl_cron', 'public.seo_brief_checks', 'DELETE')))` +
        ` and (not exists (select 1 from pg_roles where rolname='anon')` +
        ` or not has_table_privilege('anon', 'public.seo_brief_checks', 'SELECT,INSERT,UPDATE,DELETE'))`,
    },
  ],
  // 0454 (CVL-388 incident): the page-types job (cvl_cron) writes the main funnel and reads visitors.first_touch
  // (withFirstTouch). Grants derive no probe; without this an environment missing 0454 would read as present.
  '0454_cron_funnels_visitors_grants.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cvl_cron-main-funnel-first-touch',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or (has_column_privilege('cvl_cron', 'public.funnels', 'default_for', 'INSERT')` +
        ` and has_column_privilege('cvl_cron', 'public.funnels', 'default_for', 'UPDATE')` +
        ` and has_column_privilege('cvl_cron', 'public.funnel_steps', 'or_event_keys', 'INSERT')` +
        ` and has_table_privilege('cvl_cron', 'public.funnel_steps', 'DELETE')` +
        ` and has_column_privilege('cvl_cron', 'public.visitors', 'first_touch', 'SELECT')` +
        ` and not has_column_privilege('cvl_cron', 'public.visitors', 'identified_email', 'SELECT')))`,
    },
  ],
  // 0480 (CVL-488, alert CVA-70): nightly rollup-parity (cvl_cron) compares the Errors room, whose 'rollout' field
  // reads error_backfill_runs. Column grants derive no probe; without this a re-run could drop them unseen.
  // 0487 (CVL-405) is a grant alone: the nightly parity job names a page's type from its address (Traffic › Pages).
  '0487_cron_runs_page_type_by_url.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cvl_cron-page-type-by-url',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or has_function_privilege('cvl_cron', 'public.cvl_page_type_by_url(text, boolean)', 'EXECUTE'))`,
    },
  ],
  '0480_cron_reads_error_backfill_runs.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cvl_cron-error-backfill-runs',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or (has_column_privilege('cvl_cron', 'public.error_backfill_runs', 'id', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.error_backfill_runs', 'workspace_id', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.error_backfill_runs', 'ran_at', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.error_backfill_runs', 'dismissed_at', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.error_backfill_runs', 'before', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.error_backfill_runs', 'after', 'SELECT')` +
        ` and not has_table_privilege('cvl_cron', 'public.error_backfill_runs', 'SELECT')))`,
    },
  ],
  // 0374 (CVL-384): replay-sweep's cron role reads upload_count (rec1 pack) and reads/deletes replay_blobs
  // (stylesheet sweep). Grants derive no probe; without this a re-run could drop them unseen.
  '0374_cvl_cron_rec_pack_grants.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cvl_cron-rec-pack',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or (has_column_privilege('cvl_cron', 'public.replay_recordings', 'upload_count', 'SELECT')` +
        ` and has_column_privilege('cvl_cron', 'public.replay_blobs', 'last_ref_at', 'SELECT')` +
        ` and has_table_privilege('cvl_cron', 'public.replay_blobs', 'DELETE')` +
        ` and not has_table_privilege('cvl_cron', 'public.replay_blobs', 'INSERT')))`,
    },
  ],
  // 0371 (CVL-379 S3): the investigation agent's read-only login. No rule derives a role or a column
  // grant. The probe samples what it must read, what it must never read (a person), and that it cannot
  // write. The full surface is pinned by packages/db/tests/cva-investigator-role.test.ts.
  '0371_cva_investigator_role.sql': [
    {
      kind: 'privilege',
      target: 'role:cva_investigator',
      sql:
        `exists (select 1 from pg_roles where rolname='cva_investigator' and rolcanlogin and rolbypassrls and not rolsuper` +
        ` and not rolcreaterole and rolconnlimit = 2 and 'default_transaction_read_only=on' = any(rolconfig) and 'statement_timeout=5s' = any(rolconfig))`,
    },
    {
      kind: 'privilege',
      target: 'privilege:cva_investigator-read-surface',
      sql:
        `(exists (select 1 from pg_roles where rolname='cva_investigator')` +
        ` and has_table_privilege('cva_investigator', 'public.platform_errors', 'SELECT')` +
        ` and has_column_privilege('cva_investigator', 'public.email_log', 'status', 'SELECT')` +
        ` and not has_column_privilege('cva_investigator', 'public.email_log', 'recipient_masked', 'SELECT')` +
        ` and not has_column_privilege('cva_investigator', 'public.admin_refusals', 'ip', 'SELECT')` +
        ` and not has_table_privilege('cva_investigator', 'public.job_runs', 'INSERT'))`,
    },
  ],
  // 0308: the quiet-account eraser's own role (owner Q33 = A). The function derives; the role and its
  // grants do not. The grant probe samples each kind of privilege the erase needs, and the one it must
  // never have (a secret column of a table it deletes from). The full surface is pinned by
  // packages/db/tests/cvl-eraser-0308.test.ts.
  '0308_cvl_eraser_role.sql': [
    {
      kind: 'privilege',
      target: 'role:cvl_eraser',
      sql: `exists (select 1 from pg_roles where rolname='cvl_eraser' and rolcanlogin and rolbypassrls and not rolsuper and not rolcreaterole)`,
    },
    {
      kind: 'privilege',
      target: 'privilege:cvl_eraser-erase-surface',
      sql:
        `(exists (select 1 from pg_roles where rolname='cvl_eraser')` +
        ` and has_table_privilege('cvl_eraser', 'public.workspaces', 'DELETE')` +
        ` and has_table_privilege('cvl_eraser', 'public.events_v2', 'DELETE')` +
        ` and has_column_privilege('cvl_eraser', 'public.workspaces', 'billing_account_id', 'SELECT')` +
        ` and has_column_privilege('cvl_eraser', 'public.admin_users', 'role', 'SELECT')` +
        ` and has_column_privilege('cvl_eraser', 'public.admin_audit', 'action', 'INSERT')` +
        ` and has_column_privilege('cvl_eraser', 'public.billing_accounts', 'stripe_customer_id', 'UPDATE')` +
        ` and has_function_privilege('cvl_eraser', 'admin_private.admin_audit_redact(uuid, uuid)', 'EXECUTE')` +
        ` and has_function_privilege('cvl_eraser', 'admin_private.gdpr_user_email(uuid)', 'EXECUTE')` +
        ` and not has_column_privilege('cvl_eraser', 'public.api_tokens', 'secret_hash', 'SELECT')` +
        ` and not has_table_privilege('cvl_eraser', 'public.billing_accounts', 'DELETE'))`,
    },
  ],
  // 0220 is a grant alone (the Digests switch); no rule derives one. Re-running 0211 drops it silently.
  '0220_cvl_dashboard_digest_email_prefs.sql': [
    {
      kind: 'privilege',
      target: 'privilege:digest-email-prefs-dashboard',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_dashboard')` +
        ` or (has_table_privilege('cvl_dashboard', 'public.digest_email_prefs', 'SELECT')` +
        ` and has_table_privilege('cvl_dashboard', 'public.digest_email_prefs', 'INSERT')` +
        ` and has_table_privilege('cvl_dashboard', 'public.digest_email_prefs', 'UPDATE')))`,
    },
  ],
  // 0221's grants to the S35 wall-test job (SEO-42); re-running 0203 drops them silently. Every
  // grant, column by column, read through pg_attribute so a missing column is false, never an error.
  '0221_cvl_local_ro_seo_wall.sql': [
    {
      kind: 'privilege',
      target: 'privilege:seo-wall-local-ro-grants',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron') or (select bool_and(case` +
        ` when to_regclass('public.' || g.t) is null then false` +
        ` when g.c is null then has_table_privilege('cvl_cron', 'public.' || g.t, g.p)` +
        ` else exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.' || g.t) and a.attname = g.c` +
        ` and not a.attisdropped and has_column_privilege('cvl_cron', a.attrelid, a.attnum, g.p)) end)` +
        ` from (values ('events_v2', null::text, 'INSERT'), ('event_ids', null, 'SELECT'), ('event_ids', null, 'INSERT'),` +
        ` ('visitors', 'id', 'SELECT'), ('visitors', 'workspace_id', 'SELECT'), ('visitors', 'anonymous_id', 'SELECT'),` +
        ` ('visitors', 'id', 'INSERT'), ('visitors', 'workspace_id', 'INSERT'), ('visitors', 'anonymous_id', 'INSERT'), ('visitors', 'created_at', 'INSERT'),` +
        ` ('swap_experiments', null, 'SELECT'), ('swap_experiments', 'id', 'INSERT'), ('swap_experiments', 'workspace_id', 'INSERT'),` +
        ` ('swap_experiments', 'name', 'INSERT'), ('swap_experiments', 'status', 'INSERT'), ('swap_experiments', 'goal_event_key', 'INSERT'),` +
        ` ('swap_experiments', 'arms_split', 'INSERT'), ('swap_experiments', 'unit', 'INSERT'), ('swap_experiments', 'plan_doc', 'INSERT'),` +
        ` ('swap_experiments', 'status', 'UPDATE'), ('swap_experiments', 'started_at', 'UPDATE'), ('swap_experiments', 'stopped_at', 'UPDATE'),` +
        ` ('swap_experiments', 'stop_reason', 'UPDATE'), ('swap_experiments', 'target_per_arm', 'UPDATE'), ('swap_experiments', 'updated_at', 'UPDATE'),` +
        ` ('internal_visitors', 'anonymous_id', 'SELECT'), ('signup_attributions', 'user_id', 'SELECT'),` +
        ` ('signup_attributions', 'workspace_id', 'SELECT'), ('signup_attributions', 'anonymous_id', 'SELECT'),` +
        ` ('signup_attributions', 'cohort', 'SELECT'), ('signup_attributions', 'signed_up_at', 'SELECT'),` +
        ` ('stripe_events', 'workspace_id', 'SELECT'), ('stripe_events', 'applied', 'SELECT'), ('stripe_events', 'received_at', 'SELECT')) g(t, c, p)))`,
    },
  ],
  // 0232's grants to the seo-speed cron (SEO wave 4, unit E); re-running 0203 drops them silently.
  // Read the same way as 0221's: column by column through pg_attribute, a missing column is false.
  '0232_seo_speed.sql': [
    {
      kind: 'privilege',
      target: 'privilege:seo-speed-local-ro-grants',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron') or (select bool_and(case` +
        ` when to_regclass('public.' || g.t) is null then false` +
        ` when g.c is null then has_table_privilege('cvl_cron', 'public.' || g.t, g.p)` +
        ` else exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.' || g.t) and a.attname = g.c` +
        ` and not a.attisdropped and has_column_privilege('cvl_cron', a.attrelid, a.attnum, g.p)) end)` +
        ` from (values ('seo_speed_results', null::text, 'SELECT'), ('seo_speed_results', null, 'INSERT'), ('seo_speed_results', null, 'UPDATE'),` +
        ` ('seo_speed_batches', null, 'SELECT'), ('seo_speed_batches', 'status', 'UPDATE'), ('seo_speed_batches', 'last_served_at', 'UPDATE'),` +
        ` ('seo_speed_batches', 'finished_at', 'UPDATE'), ('seo_speed_items', null, 'SELECT'), ('seo_speed_items', 'status', 'UPDATE'),` +
        ` ('seo_speed_items', 'attempts', 'UPDATE'), ('seo_speed_items', 'picked_at', 'UPDATE'), ('seo_speed_items', 'called_at', 'UPDATE'),` +
        ` ('seo_speed_items', 'finished_at', 'UPDATE'), ('seo_speed_items', 'reason', 'UPDATE'),` +
        ` ('api_audit', 'workspace_id', 'SELECT'), ('api_audit', 'operation', 'SELECT'), ('api_audit', 'at', 'SELECT')) g(t, c, p)))`,
    },
  ],
  // 0250 takes anon and authenticated off every relation and sequence in public, and out of
  // postgres's default ACL in public and storage. The function revokes derive; these two do not.
  // 0251 takes USAGE on public away from anon and authenticated (and PUBLIC, which carried it).
  '0251_api_roles_off_public_schema.sql': [
    {
      kind: 'privilege',
      target: 'privilege:api-roles-off-public-schema',
      sql:
        `not exists (select 1 from pg_roles r where r.rolname in ('anon', 'authenticated')` +
        ` and has_schema_privilege(r.oid, 'public', 'USAGE'))`,
    },
  ],
  '0250_revoke_api_role_grants.sql': [
    {
      kind: 'privilege',
      target: 'privilege:api-roles-off-public-relations',
      sql:
        `not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace` +
        ` cross join (select rolname from pg_roles where rolname in ('anon', 'authenticated')) r` +
        ` where n.nspname='public' and ((c.relkind in ('r', 'p', 'v', 'm', 'f')` +
        ` and has_table_privilege(r.rolname, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))` +
        ` or (c.relkind = 'S' and has_sequence_privilege(r.rolname, c.oid, 'USAGE,SELECT,UPDATE'))))`,
    },
    {
      kind: 'privilege',
      target: 'privilege:api-roles-off-default-acl',
      sql:
        `not exists (select 1 from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace,` +
        ` aclexplode(d.defaclacl) a where n.nspname in ('public', 'storage')` +
        ` and d.defaclrole = (select oid from pg_roles where rolname='postgres')` +
        ` and a.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated')))`,
    },
  ],
  // 0304 is built out of band like 0208, so the gate asks for the finished index too.
  '0304_events_v2_ws_received_index.sql': [
    {
      kind: 'index',
      target: 'index-valid:idx_events_v2_ws_received',
      sql:
        `coalesce((select x.indisvalid from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='idx_events_v2_ws_received'), false)`,
    },
  ],
  // 0450 (CVL-442 S6/S9) is built out of band like 0304, so the gate asks for the finished index too.
  '0450_events_v2_issue_cover.sql': [
    {
      kind: 'index',
      target: 'index-valid:idx_events_v2_issue_cover',
      sql:
        `coalesce((select x.indisvalid from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='idx_events_v2_issue_cover'), false)`,
    },
  ],
  // 0517 (CVL-623) is built out of band like 0450/0464 (the night build, then the file, then the merge): to_regclass alone
  // passes an INVALID parent, so the gate asks each of the four for a valid index (review #1815).
  '0517_mcp_read_indexes.sql': [
    {
      kind: 'index',
      target: 'index-valid:idx_events_v2_ws_stage',
      sql:
        `coalesce((select x.indisvalid from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='idx_events_v2_ws_stage'), false)`,
    },
    {
      kind: 'index',
      target: 'index-valid:idx_events_v2_ws_internal',
      sql:
        `coalesce((select x.indisvalid from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='idx_events_v2_ws_internal'), false)`,
    },
    {
      kind: 'index',
      target: 'index-valid:idx_gsc_page_day_ws_day',
      sql:
        `coalesce((select x.indisvalid from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='idx_gsc_page_day_ws_day'), false)`,
    },
    {
      kind: 'index',
      target: 'index-valid:idx_seo_gsc_query_day_ws_day',
      sql:
        `coalesce((select x.indisvalid from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='idx_seo_gsc_query_day_ws_day'), false)`,
    },
  ],
  // 0464 (CVL-468) is built out of band like 0450, so the gate asks for the finished index too.
  '0464_events_v2_ws_unstitched_index.sql': [
    {
      kind: 'index',
      target: 'index-valid:idx_events_v2_ws_unstitched',
      sql:
        `coalesce((select x.indisvalid from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='idx_events_v2_ws_unstitched'), false)`,
    },
  ],
  // 0528 (CVL-637) is built out of band like 0450, so the gate asks for both finished indexes too.
  '0528_events_v2_stage_cover.sql': [
    {
      kind: 'index',
      target: 'index-valid:idx_events_v2_stage_cover',
      sql:
        `coalesce((select x.indisvalid from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='idx_events_v2_stage_cover'), false)`,
    },
    {
      kind: 'index',
      target: 'index-valid:idx_events_v2_stage_revenue',
      sql:
        `coalesce((select x.indisvalid from pg_index x join pg_class i on i.oid = x.indexrelid` +
        ` join pg_namespace n on n.oid = i.relnamespace` +
        ` where n.nspname='public' and i.relname='idx_events_v2_stage_revenue'), false)`,
    },
  ],
  // 0541 (CVL-532 funnel default): the page-types job (cvl_cron) fits a site's stage steps (stage-default.ts).
  // Grants derive no probe; without this an environment missing 0541 would read as present.
  '0541_cron_stage_steps_grants.sql': [
    {
      kind: 'privilege',
      target: 'privilege:cvl_cron-stage-steps',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
        ` or (has_column_privilege('cvl_cron', 'public.event_mappings', 'rule', 'INSERT')` +
        ` and has_table_privilege('cvl_cron', 'public.event_mappings', 'DELETE')` +
        ` and not has_table_privilege('cvl_cron', 'public.event_mappings', 'UPDATE')` +
        ` and has_column_privilege('cvl_cron', 'public.workspaces', 'funnel_template', 'UPDATE')` +
        ` and not has_column_privilege('cvl_cron', 'public.workspaces', 'name', 'UPDATE')))`,
    },
  ],
  // 0381 (CVL-388 S24) renames the 28-day snapshot table seo_gsc_queries_snapshot and puts a VIEW in its name;
  // no rule derives a rename. 0239's `rls:seo_gsc_queries` (relrowsecurity on a table) can never pass on a view,
  // so the same target asks what keeps the rows locked now: the name is a security_invoker view (it reads with
  // the caller's rights, so RLS still applies underneath) and the kept snapshot table still has RLS on.
  '0381_gsc_query_day.sql': [
    {
      kind: 'rls',
      target: 'rls:seo_gsc_queries',
      sql:
        `coalesce((select c.relkind = 'v' and 'security_invoker=true' = any(coalesce(c.reloptions, '{}'))` +
        ` from pg_class c where c.oid = to_regclass('public.seo_gsc_queries')), false)` +
        ` and coalesce((select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.seo_gsc_queries_snapshot')), false)`,
    },
  ],
  // 0392 (CVL-388 QA-072) is column grants and a policy alone: the Shopify app home's visits read its own shops'
  // sessions (reports.kpiTotals). No rule derives a column grant, and the policy name is unquoted.
  '0392_shopify_reads_sessions.sql': [
    {
      kind: 'privilege',
      target: 'privilege:shopify-reads-sessions',
      sql:
        `(not exists (select 1 from pg_roles where rolname='cvl_shopify')` +
        ` or (has_column_privilege('cvl_shopify', 'public.sessions', 'workspace_id', 'SELECT') and has_column_privilege('cvl_shopify', 'public.sessions', 'visitor_id', 'SELECT') and has_column_privilege('cvl_shopify', 'public.sessions', 'started_at', 'SELECT') and has_column_privilege('cvl_shopify', 'public.sessions', 'is_internal', 'SELECT') and has_column_privilege('cvl_shopify', 'public.sessions', 'is_visit', 'SELECT') and has_column_privilege('cvl_shopify', 'public.sessions', 'likely_bot', 'SELECT') and has_column_privilege('cvl_shopify', 'public.sessions', 'converted', 'SELECT') and has_column_privilege('cvl_shopify', 'public.sessions', 'crashed', 'SELECT') and has_column_privilege('cvl_shopify', 'public.sessions', 'engaged_ms', 'SELECT') and has_column_privilege('cvl_shopify', 'public.sessions', 'entry_utm_source', 'SELECT') and has_column_privilege('cvl_shopify', 'public.sessions', 'entry_utm_campaign', 'SELECT')` +
        ` and has_column_privilege('cvl_shopify', 'public.sessions', 'entry_channel_detail', 'SELECT') and has_column_privilege('cvl_shopify', 'public.sessions', 'entry_platform', 'SELECT') and has_column_privilege('cvl_shopify', 'public.sessions', 'entry_device', 'SELECT')` +
        ` and exists (select 1 from pg_policies where schemaname='public' and tablename='sessions' and policyname='cvl_shopify_own')))`,
    },
  ],
  // 0303 (D4) drops the three materialized views and renames 0302's tables to their names; no rule
  // derives a rename, a dropped view or an unscheduled job. The _next tables' probes become absence
  // (their indexes and RLS flags go with them), the 0016/0034 view probes are replaced by "an ordinary
  // table with RLS", and the job's absence is asked through query_to_xml (pg_cron may not exist).
  '0303_rollup_daily_swap.sql': [
    ...['rollup_daily_events', 'rollup_daily_stage_visitors', 'rollup_daily_paths'].flatMap((t): Probe[] => [
      { kind: 'absent-table', target: `table:${t}_next`, sql: `to_regclass('public.${t}_next') is null` },
      {
        kind: 'table',
        target: `view:${t}`,
        sql: `coalesce((select c.relkind = 'r' and c.relrowsecurity from pg_class c where c.oid = to_regclass('public.${t}')), false)`,
      },
      {
        kind: 'privilege',
        target: `privilege:${t}-cron-writes`,
        sql:
          `(not exists (select 1 from pg_roles where rolname='cvl_cron')` +
          ` or (to_regclass('public.${t}') is not null and has_table_privilege('cvl_cron', 'public.${t}', 'INSERT')` +
          ` and has_table_privilege('cvl_cron', 'public.${t}', 'DELETE')))`,
      },
    ]),
    {
      kind: 'index',
      target: 'index:idx_rollup_daily_stage_visitors_day',
      sql: `to_regclass('public.idx_rollup_daily_stage_visitors_day') is not null`,
    },
    {
      kind: 'cron',
      target: 'cron:rollups-refresh',
      sql:
        `case when to_regclass('cron.job') is null then true` +
        ` else query_to_xml('select not exists (select 1 from cron.job where jobname = ''rollups-refresh'') as ok', false, true, '')::text` +
        ` like '%<ok>true</ok>%' end`,
    },
  ],
};

/**
 * Comments first, always. Every migration in this repo opens with a long prose
 * header, and those headers discuss tables by name — `-- create table api_usage`
 * appears in `0050`'s own explanation of why it is dropping one. Stripping
 * comments before matching is the difference between 184 probes and a hundred
 * probes for objects nothing creates.
 */
export function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*--.*$/gm, '');
}

/** Single quotes doubled, so an object name carrying one cannot end the literal. */
const q = (v: string): string => v.replace(/'/g, "''");

/**
 * S40 — A SCHEMA OTHER THAN `public`. `0177_corpus.sql` is the first migration
 * to create objects in a schema of its own (`corpus.builds`,
 * `corpus.upsert_run`), and every rule below used to read `(?:public\.)?NAME`.
 * On `corpus.builds` that captured `corpus` as the NAME and derived
 * `to_regclass('public.corpus') is not null` — false on a correct production,
 * forever, which is a DO NOT DEPLOY on every deploy after it.
 *
 * So the rules that create or drop a table, a function or an index capture an
 * optional schema. No schema, or `public`, derives EXACTLY the probe and the
 * target it did before — the probe set over 0001–0176 is unchanged, and
 * packages/db/tests/corpus-0177.test.ts pins that.
 * Any other schema is named in the probe and qualifies the target, so
 * `corpus.runs` and a future `public.runs` are two objects, not one.
 */
// A name followed by `.`, `%` or a word character is not a name: `public.%I` in a
// format() string is a schema before a dynamic name (0269), so it derives nothing.
const SCHEMA = '(?:"?([a-z0-9_]+)"?\\.)?';
const nsp = (s: string): string => s || 'public';
const qualified = (s: string, n: string): string => (s && s !== 'public' ? `${s}.${n}` : n);

const RULES: {
  kind: ProbeKind;
  re: RegExp;
  sql: (...a: string[]) => string;
  target: (...a: string[]) => string;
  onTable?: (...a: string[]) => string | undefined;
}[] = [
  {
    kind: 'table',
    re: new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?${SCHEMA}"?([a-z0-9_]+)"?(?![\\w.%])`, 'gi'),
    sql: (s, n) => `to_regclass('${nsp(s)}.${n}') is not null`,
    target: (s, n) => `table:${qualified(s, n)}`,
  },
  {
    // The shape an existence-only check cannot express. `0050` dropped two
    // tables `0049` had created; a database that skipped it still HAS them, and
    // asking "does api_usage exist" answers yes in both the healthy and the
    // broken case. The claim a drop makes is absence.
    kind: 'absent-table',
    re: new RegExp(`drop\\s+table\\s+(?:if\\s+exists\\s+)?${SCHEMA}"?([a-z0-9_]+)"?(?![\\w.%])`, 'gi'),
    sql: (s, n) => `to_regclass('${nsp(s)}.${n}') is null`,
    target: (s, n) => `table:${qualified(s, n)}`,
  },
  {
    // Schema-aware like the table rules (0178 adds a column to corpus.pages).
    // No schema, or `public`, derives exactly the probe and target it did before.
    kind: 'column',
    re: new RegExp(`alter\\s+table\\s+(?:if\\s+exists\\s+)?${SCHEMA}"?([a-z0-9_]+)"?\\s+add\\s+column\\s+(?:if\\s+not\\s+exists\\s+)?"?([a-z0-9_]+)"?`, 'gi'),
    sql: (s, t, c) =>
      `exists (select 1 from information_schema.columns where table_schema='${nsp(s)}'` +
      ` and table_name='${t}' and column_name='${c}')`,
    target: (s, t, c) => `column:${qualified(s, t)}.${c}`,
    onTable: (s, t) => qualified(s, t),
  },
  {
    // The column half of the drop problem, and it is here BEFORE the shape
    // exists rather than after it bites. `drop column` shares the key
    // `column:t.c` with `add column`, so resolution retires the old probe the
    // same way a dropped table retires its create.
    //
    // No migration in this repo drops a column today. That is exactly why the
    // rule is cheap now: the first one that does would otherwise leave the
    // parity query demanding a column that is supposed to be gone —
    // unsatisfiable, DO NOT DEPLOY forever, which is the bug this file already
    // had once for tables and is the more dangerous kind because it looks
    // like diligence.
    kind: 'absent-column',
    re: new RegExp(`alter\\s+table\\s+(?:if\\s+exists\\s+)?${SCHEMA}"?([a-z0-9_]+)"?\\s+drop\\s+column\\s+(?:if\\s+exists\\s+)?"?([a-z0-9_]+)"?`, 'gi'),
    sql: (s, t, c) =>
      `not exists (select 1 from information_schema.columns where table_schema='${nsp(s)}'` +
      ` and table_name='${t}' and column_name='${c}')`,
    target: (s, t, c) => `column:${qualified(s, t)}.${c}`,
    onTable: (s, t) => qualified(s, t),
  },
  {
    kind: 'function',
    re: new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+${SCHEMA}"?([a-z0-9_]+)"?(?![\\w.%])`, 'gi'),
    sql: (s, n) =>
      `exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
      ` where n.nspname='${nsp(s)}' and p.proname='${n}')`,
    target: (s, n) => `function:${qualified(s, n)}`,
  },
  {
    // 0265 dropped 0245's meter functions; with no absent rule the query kept
    // demanding them — DO NOT DEPLOY on a correct production, as tables once did.
    kind: 'absent-function',
    re: new RegExp(`drop\\s+function\\s+(?:if\\s+exists\\s+)?${SCHEMA}"?([a-z0-9_]+)"?(?![\\w.%])`, 'gi'),
    sql: (s, n) =>
      `not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace` +
      ` where n.nspname='${nsp(s)}' and p.proname='${n}')`,
    target: (s, n) => `function:${qualified(s, n)}`,
  },
  {
    // An index lives in its TABLE's schema, so the schema comes from `on`.
    kind: 'index',
    re: new RegExp(
      `create\\s+(?:unique\\s+)?index\\s+(?:concurrently\\s+)?(?:if\\s+not\\s+exists\\s+)?"?([a-z0-9_]+)"?` +
        `(?:\\s+on\\s+${SCHEMA}"?([a-z0-9_]+)"?)?`,
      'gi',
    ),
    sql: (n, s) => `to_regclass('${nsp(s)}.${n}') is not null`,
    target: (n, s) => `index:${qualified(s, n)}`,
    onTable: (_n, s, t) => (t ? qualified(s, t) : t),
  },
  {
    // The index half of the drop problem (CVL-442 S2, 0505): `drop index` shares the key `index:x` with its create,
    // so a later drop retires the create's probe instead of demanding an index that is supposed to be gone.
    kind: 'absent-index',
    re: new RegExp(`drop\\s+index\\s+(?:concurrently\\s+)?(?:if\\s+exists\\s+)?${SCHEMA}"?([a-z0-9_]+)"?(?![\\w.%])`, 'gi'),
    sql: (s, n) => `to_regclass('${nsp(s)}.${n}') is null`,
    target: (s, n) => `index:${qualified(s, n)}`,
  },
  {
    /**
     * CVL-199. A named CHECK or FOREIGN KEY constraint is a schema claim in the
     * strongest sense — it is the guarantee itself, not a container for one —
     * and `0091` was the first migration whose only effect was to replace one.
     * It derived nothing, so `coverageGaps` reported it, correctly: declaring
     * it under NO_SCHEMA_CLAIM would have been recording a false statement in
     * the one list whose job is to be true.
     *
     * `drop constraint if exists` is deliberately NOT read as an absence probe.
     * It appears here only as the first half of a replace, and reading it would
     * emit `absent` and `present` for one name in one file, where last-writer
     * wins would have to break the tie on statement order — the ambiguity this
     * module's own header warns about. A migration that only ever DROPS a
     * constraint would go to NO_SCHEMA_CLAIM with that said out loud.
     */
    kind: 'constraint',
    re: /alter\s+table\s+(?:public\.)?"?[a-z0-9_]+"?\s+add\s+constraint\s+"?([a-z0-9_]+)"?/gi,
    sql: (n) =>
      `exists (select 1 from pg_constraint c join pg_namespace n on n.oid = c.connamespace` +
      ` where n.nspname='public' and c.conname='${n}')`,
    target: (n) => `constraint:${n}`,
  },
  {
    // NOT schema-aware, deliberately. `0031` locks `partman.template_public_events_v2`
    // inside a block that only runs where pg_partman exists; reading that would add a
    // probe to an environment-dependent object and change 0001–0176's probe set. A
    // corpus table's RLS is asserted by packages/db/tests/corpus-0177.test.ts instead.
    kind: 'rls',
    re: /alter\s+table\s+(?:public\.)?"?([a-z0-9_]+)"?\s+enable\s+row\s+level\s+security/gi,
    sql: (n) =>
      `(select c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace` +
      ` where n.nspname='public' and c.relname='${n}')`,
    target: (n) => `rls:${n}`,
    onTable: (n) => n,
  },
  {
    // Materialized views and views. `0016_rollups.sql` creates three, and until
    // this rule existed production held three relations no probe named — found
    // by asking the database what it has and diffing against what the repo
    // creates, which is the inverse of the check this file performs.
    //
    // The file was not "uncovered": it also creates indexes, so it derived
    // probes and the coverage gate was satisfied. THAT is the subtle version of
    // the defect this ticket is about — a migration can be PARTLY probed and
    // look wholly probed. `366`'s per-CREATE assertion is what closes it.
    kind: 'view',
    // Schema-qualified like tables and functions: 0260 creates admin_private.cron_job_runs_v,
    // which `(?:public\.)?NAME` read as a view named `admin_private`.
    re: new RegExp(`create\\s+(?:or\\s+replace\\s+)?(?:materialized\\s+)?view\\s+(?:if\\s+not\\s+exists\\s+)?${SCHEMA}"?([a-z0-9_]+)"?(?![\\w.%])`, 'gi'),
    sql: (s, n) => `to_regclass('${nsp(s)}.${n}') is not null`,
    target: (s, n) => `view:${qualified(s, n)}`,
  },
  {
    // RLS policies. `relrowsecurity` says the lock is ON; it says nothing about
    // whether anyone can open it. CVL-216's production fix was literally "RLS
    // on, zero policies" — a state where the flag reads healthy and every read
    // is denied. An environment missing a policy is either locked out or, if it
    // is a permissive one nothing replaced, exposed.
    kind: 'policy',
    re: /create\s+policy\s+"([^"]+)"\s+on\s+(?:public\.)?"?([a-z0-9_]+)"?/gi,
    sql: (p, t) =>
      `exists (select 1 from pg_policies where schemaname='public'` +
      ` and tablename='${t}' and policyname='${q(p)}')`,
    target: (p, t) => `policy:${t}.${p}`,
    onTable: (_p, t) => t,
  },
  {
    kind: 'extension',
    re: /create\s+extension\s+(?:if\s+not\s+exists\s+)?"?([a-z0-9_]+)"?/gi,
    sql: (n) => `exists (select 1 from pg_extension where extname='${n}')`,
    target: (n) => `extension:${n}`,
  },
  {
    // CVL-582 (S13's tail, 0526): `drop extension` shares the key `extension:x` with its create, so a later drop retires
    // the create's probe instead of demanding an extension that is meant to be gone (as absent-index does for indexes).
    kind: 'absent-extension',
    re: /drop\s+extension\s+(?:if\s+exists\s+)?"?([a-z0-9_]+)"?/gi,
    sql: (n) => `not exists (select 1 from pg_extension where extname='${n}')`,
    target: (n) => `extension:${n}`,
  },
  {
    kind: 'trigger',
    re: /create\s+trigger\s+"?([a-z0-9_]+)"?/gi,
    sql: (n) => `exists (select 1 from pg_trigger where tgname='${n}' and not tgisinternal)`,
    target: (n) => `trigger:${n}`,
  },
  {
    kind: 'absent-trigger',
    re: /drop\s+trigger\s+(?:if\s+exists\s+)?"?([a-z0-9_]+)"?/gi,
    sql: (n) => `not exists (select 1 from pg_trigger where tgname='${n}' and not tgisinternal)`,
    target: (n) => `trigger:${n}`,
  },
  {
    kind: 'schema',
    re: /create\s+schema\s+(?:if\s+not\s+exists\s+)?"?([a-z0-9_]+)"?/gi,
    sql: (n) => `exists (select 1 from pg_namespace where nspname='${n}')`,
    target: (n) => `schema:${n}`,
  },
];

/**
 * A revoke on a function, which is the only migration in this repo whose whole
 * effect is a privilege — and it is a security one. `0071` closes CVL-226:
 * Supabase's schema-level default privileges hand `anon` EXECUTE on every new
 * function at creation time, so `0055`'s `revoke … from public` left a
 * workspace-scoped email-enumeration RPC reachable through PostgREST. An
 * environment missing `0071` has that open and every existence probe passes.
 *
 * Separate from RULES because it emits one probe per ROLE, not one per match.
 */
const REVOKE_FUNCTION =
  /revoke\s+([a-z ,]+?)\s+on\s+function\s+(?:public\.)?"?([a-z0-9_]+)"?\s*\(([^)]*)\)\s*from\s+([a-z0-9_, ]+)/gi;

export function deriveProbes(rawSql: string): Probe[] {
  const sql = stripComments(rawSql);
  const probes: Probe[] = [];

  // Statement order, not rule order: `drop trigger if exists x; create trigger x`
  // (0039, 0185) must resolve to the create, so one object's drop and create in
  // one file resolve to the one written last — a file's probes are its final state.
  const matched: { at: number; probe: Probe }[] = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    for (const m of sql.matchAll(rule.re)) {
      const args = m.slice(1).map((a) => a ?? '');
      matched.push({
        at: m.index ?? 0,
        probe: {
          kind: rule.kind,
          sql: rule.sql(...args),
          target: rule.target(...args),
          onTable: rule.onTable?.(...args) || undefined,
        },
      });
    }
  }
  const last = new Map<string, Probe>();
  for (const { probe } of matched.sort((a, b) => a.at - b.at)) {
    last.delete(probe.target);
    last.set(probe.target, probe);
  }
  probes.push(...last.values());

  REVOKE_FUNCTION.lastIndex = 0;
  for (const m of sql.matchAll(REVOKE_FUNCTION)) {
    const [, , fn = '', args = '', rolesRaw = ''] = m;
    const signature = `public.${fn}(${args.replace(/\s+/g, ' ').trim()})`;
    for (const role of rolesRaw.split(',').map((r) => r.trim()).filter(Boolean)) {
      // `public` IS SKIPPED, and this is a real limit rather than a shortcut.
      // It is a pseudo-role: there is no `pg_roles` row for it, and
      // `has_function_privilege('public', …)` errors rather than answering. The
      // honest probe for `revoke … from public` reads `pg_proc.proacl` for the
      // absence of an `=X/` entry, which is a different shape and a different
      // ticket. `0055`'s revoke-from-public is therefore NOT probed — it is
      // covered in practice by `0071`, whose revoke names real roles and is the
      // one that actually closed CVL-226.
      if (role === 'public') continue;

      // EXECUTE, ALWAYS — never the verb the migration wrote. `0055` says
      // `revoke ALL on function`, and `has_function_privilege` rejects `ALL`
      // with `unrecognized privilege type`: EXECUTE is the only function
      // privilege Postgres has. Passing the source verb through would put a
      // statement in the parity query that ERRORS instead of answering, and an
      // erroring query is indistinguishable from a failing check by anyone
      // reading the output in a hurry.
      const priv = 'EXECUTE';

      // `has_function_privilege` also errors on a role that does not exist, and
      // `0071` itself is guarded by `if exists (select 1 from pg_roles …)` for
      // exactly that reason — a local database has no `anon`. The probe carries
      // the same guard, so it reads TRUE ("nothing to revoke here") rather than
      // blowing up the whole parity query on a developer machine.
      // TWO guards, and the second is the one this tool actually needs.
      //
      // `has_function_privilege` errors on a role that does not exist — `0071`
      // itself is wrapped in `if exists (select 1 from pg_roles …)` for exactly
      // that reason, since a local database has no `anon`.
      //
      // It ALSO errors on a function that does not exist, with `function …
      // does not exist`, and that is the case this whole tool is for: a
      // database missing migrations. Probing a revoke on a function that was
      // never created would abort the query on precisely the database the
      // query was run to diagnose. `to_regprocedure` answers NULL instead of
      // raising, so the probe reads TRUE — "nothing here to have revoked" —
      // and the function's own absence is reported by `0055`'s create probe,
      // which is where that fact belongs.
      probes.push({
        kind: 'privilege',
        target: `privilege:${role}:${signature}:${priv}`,
        sql:
          `(not exists (select 1 from pg_roles where rolname='${role}')` +
          ` or to_regprocedure('${signature}') is null` +
          ` or not has_function_privilege('${role}', '${signature}', '${priv}'))`,
      });
    }
  }

  // A migration can name the same object twice — `create table if not exists`
  // followed by an index on it, or a drop repeated across branches. One probe
  // per distinct expression.
  return [...new Map(probes.map((p) => [p.sql, p])).values()];
}

export function migrationFiles(dir: string = MIGRATIONS_DIR): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

export function deriveAll(dir: string = MIGRATIONS_DIR): MigrationProbes[] {
  return migrationFiles(dir).map((file) => ({
    file,
    probes: [...deriveProbes(readFileSync(join(dir, file), 'utf8')), ...(DECLARED_PROBES[file] ?? [])],
  }));
}

/**
 * The gate. A migration that derives no probe AND is not declared in
 * `NO_SCHEMA_CLAIM` is a hole in the pre-deploy check that nothing else would
 * report. This is what `366` asserts is empty, and what goes red the day
 * someone adds a migration in a shape these rules do not read.
 */
export function coverageGaps(dir: string = MIGRATIONS_DIR): string[] {
  return [
    ...deriveAll(dir)
      .filter((m) => m.probes.length === 0 && !(m.file in NO_SCHEMA_CLAIM))
      .map((m) => m.file),
    ...redefinitionGaps(dir),
  ];
}

/**
 * CVL-388 (2026-10-19, the 0385 false PASS): a derived probe asks that a named object EXISTS. A migration that
 * re-adds a constraint an earlier one made (drop + add, same name), or replaces a function or view an earlier one
 * defined, leaves it existing either way, so "exists" is true before and after and passes a database the
 * migration never reached. 0385 widened home_tile_prefs_tiles_check from 3 to 3–4 tiles; the gate said applied, prod
 * still had 0273's. Such a migration must declare a definition probe for each object it redefines:
 * `constraint-def:<name>…`, `function-body:<schema>.<name>…` or `view-def:<name>…` (0376 and 0377 do).
 * A trigger dropped and created again under its name (0401's admin_registry_workspace_upsert) is the same shape:
 * `trigger-def:<name>…`, a probe on pg_get_triggerdef.
 */
export function redefinitionGaps(dir: string = MIGRATIONS_DIR): string[] {
  const seen = { constraint: new Set<string>(), function: new Set<string>(), view: new Set<string>(), trigger: new Set<string>() };
  const gaps: string[] = [];
  const names = (sql: string, re: RegExp) => [...sql.matchAll(re)].map((m) => m[1]!.toLowerCase());
  for (const file of migrationFiles(dir)) {
    // A grandfathered file still records what it defines, so a later file redefining it is still caught.
    const reported = !(file in GRANDFATHERED_REDEFINITIONS);
    const sql = stripComments(readFileSync(join(dir, file), 'utf8'));
    const declared = (DECLARED_PROBES[file] ?? []).map((p) => p.target.toLowerCase());
    const found = {
      constraint: names(sql, /add\s+constraint\s+"?([a-z0-9_]+)"?/gi),
      function: names(sql, /create\s+or\s+replace\s+function\s+(?:[a-z0-9_]+\.)?"?([a-z0-9_]+)"?\s*\(/gi),
      view: names(sql, /create\s+or\s+replace\s+view\s+(?:[a-z0-9_]+\.)?"?([a-z0-9_]+)"?/gi),
      trigger: names(sql, /create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+"?([a-z0-9_]+)"?/gi),
    };
    const prefix = { constraint: 'constraint-def:', function: 'function-body:', view: 'view-def:', trigger: 'trigger-def:' } as const;
    for (const kind of ['constraint', 'function', 'view', 'trigger'] as const) {
      for (const name of new Set(found[kind])) {
        const redefines = seen[kind].has(name);
        const covered = declared.some((t) => t.startsWith(prefix[kind]) && t.includes(name));
        if (reported && redefines && !covered) gaps.push(`${file}: redefines ${kind} ${name} with no ${prefix[kind]} probe`);
      }
    }
    for (const kind of ['constraint', 'function', 'view', 'trigger'] as const) for (const name of found[kind]) seen[kind].add(name);
    for (const name of tableConstraintNames(sql)) seen.constraint.add(name);
    for (const name of names(sql, /create\s+(?:or\s+replace\s+)?function\s+(?:[a-z0-9_]+\.)?"?([a-z0-9_]+)"?\s*\(/gi)) seen.function.add(name);
    for (const name of names(sql, /create\s+(?:or\s+replace\s+)?view\s+(?:[a-z0-9_]+\.)?"?([a-z0-9_]+)"?/gi)) seen.view.add(name);
  }
  return gaps;
}

/**
 * The constraints a `create table` names, explicitly (`constraint <name>`) or as Postgres names an unnamed column
 * CHECK (`<table>_<column>_check`): 0273 made home_tile_prefs_tiles_check that way, and 0385 re-added it.
 */
export function tableConstraintNames(sql: string): string[] {
  const out: string[] = [];
  for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:[a-z0-9_]+\.)?"?([a-z0-9_]+)"?\s*\(/gi)) {
    const table = m[1]!.toLowerCase();
    let depth = 1;
    let i = m.index! + m[0].length;
    const start = i;
    for (; i < sql.length && depth > 0; i++) depth += sql[i] === '(' ? 1 : sql[i] === ')' ? -1 : 0;
    const body = sql.slice(start, i - 1);
    // Split the body at its top-level commas: one column or table constraint each.
    const parts: string[] = [];
    let level = 0;
    let from = 0;
    for (let j = 0; j < body.length; j++) {
      if (body[j] === '(') level++;
      else if (body[j] === ')') level--;
      else if (body[j] === ',' && level === 0) { parts.push(body.slice(from, j)); from = j + 1; }
    }
    parts.push(body.slice(from));
    for (const part of parts) {
      const named = /\bconstraint\s+"?([a-z0-9_]+)"?/i.exec(part);
      if (named) out.push(named[1]!.toLowerCase());
      const column = /^\s*"?([a-z0-9_]+)"?\s/i.exec(part);
      if (!named && column && !/^(primary|unique|foreign|check|exclude|like)$/i.test(column[1]!) && /\bcheck\s*\(/i.test(part)) {
        out.push(`${table}_${column[1]!.toLowerCase()}_check`);
      }
    }
  }
  return out;
}

/** Redefinitions applied and verified before the definition rule (CVL-388, 2026-10-19). New files never go here. */
// Each listed file's redefined objects were compared on prod 2026-10-19 against the definitions master's migrations
// produce (pglite catalog vs prod catalog: pg_get_constraintdef, md5(prosrc)): 41 equal, 3 function bodies equal but
// for CRLF line endings (cvl_credits_for_usd, cvl_spend_block, digest_recipient_emails); the constraints first made inside
// a create table (7 equal; billing_accounts_plan_check absent on both, superseded by _fkey). None was a false PASS.
const V = 'definition verified equal on prod 2026-10-19 (CVL-388 parity audit)';
export const GRANDFATHERED_REDEFINITIONS: Readonly<Record<string, string>> = {
  '0148_stripe_customer.sql': V,
  '0248_credit_monthly_reset.sql': V,
  '0268_plan_lineup.sql': V,
  '0269_storage_all_in_supabase.sql': V,
  '0319_page_type_rules.sql': V,
  '0340_ops_alert_error_counts.sql': V,
  '0351_form_purposes_tag_forms.sql': V,
  '0081_digest_email_log_skip_status.sql': V,
  '0091_demo_no_write_scope_structural.sql': V,
  '0092_digest_email_log_unmailable_status.sql': V,
  '0113_board_items_tickets.sql': V,
  '0117_heatmap_requested_captures.sql': V,
  '0128_seed_owner_memberships_ownerless_only.sql': V,
  '0155_digest_recipients_skip_removed.sql': V,
  '0165_proposal_drafts_and_copy_blocks.sql': V,
  '0168_content_drafts_review.sql': V,
  '0185_corpus_classes_tombstones.sql': V,
  '0189_corpus_discovery.sql': V,
  '0199_seo_audit_list_source.sql': V,
  '0225_seo_backlink_history.sql': V,
  '0235_crawl_jobs.sql': V,
  '0237_member_removed_rls.sql': V,
  '0239_seo_room_rebuild.sql': V,
  '0245_billing_accounts.sql': V,
  '0252_lifecycle_email_log.sql': V,
  '0253_admin_foundation.sql': V,
  '0254_credit_ledger_promo_clawback_expiry.sql': V,
  '0255_promo_codes_plan_overrides.sql': V,
  '0256_price_books.sql': V,
  '0257_admin_reporting.sql': V,
  '0259_account_controls.sql': V,
  '0261_fix_ledger_workspace_erase.sql': V,
  '0265_vendor_calls.sql': V,
  '0270_stripe_live.sql': V,
  '0280_swap_test_results.sql': V,
  '0314_vendor_calls_billed_to.sql': V,
  '0330_vendor_call_actions.sql': V,
  '0331_crawl_pages_allowance.sql': V,
  '0346_pricing_v2_pro_steps.sql': V,
  '0349_pricing_v2_allowances_grants.sql': V,
  '0350_pricing_v2_auto_scale.sql': V,
  '0353_pricing_v2_pages_crawl_prune.sql': V,
  '0357_account_close_retention.sql': V,
  '0358_comp_plan_visits.sql': V,
  '0381_gsc_query_day.sql': V,
};


export interface ResolvedProbe extends Probe {
  /** The migration whose statement won this object's final state. */
  file: string;
}

/**
 * THE PROBE SET IS A FINAL STATE, NOT A LIST OF EVERY STATEMENT EVER WRITTEN —
 * and getting this wrong makes the tool worse than useless, because it fails on
 * a HEALTHY database.
 *
 * The first working version emitted one probe per statement and produced, in
 * the same query:
 *
 *   c5   0001_init            to_regclass('public.events') is not null
 *   c44  0014_cutover         to_regclass('public.events') is null
 *   c140 0049_api_credentials to_regclass('public.api_usage') is not null
 *   c147 0050_drop_orphans    to_regclass('public.api_usage') is null
 *
 * Two contradictions that can never both be true, so "every column must be
 * true" was unsatisfiable and the answer was DO NOT DEPLOY forever. A check
 * that always says no is the same as no check, and it is the more dangerous of
 * the two because it looks like diligence.
 *
 * `migrate.ts` applies files in filename-sort order, so the resolution is that
 * order and last writer wins per OBJECT — which is why `create table events`
 * and `drop table events` deliberately share the key `table:events`. It gets
 * the multi-hop cases right for free: `api_audit` is created by 0049, dropped
 * by 0050, and created again by 0052, and the surviving probe is the 0052 one.
 *
 * A dropped table takes its dependents with it — an index, a column or an RLS
 * flag on a table that no longer exists is a probe that can never pass.
 *
 * ponytail: the dependent sweep keys on the table NAME parsed from the
 * statement. An index created with no `on <table>` clause visible to the regex
 * keeps no owner and would survive its table's drop; none exists in this repo
 * today and `366` would go red naming the index if one ever did.
 */
/**
 * Probe targets a LATER-applied migration retires even though an earlier-NUMBERED file
 * creates them last by filename. Each entry names the replacement that is probed instead,
 * so the guarantee is still checked, just under its new name.
 *
 * `billing_accounts_plan_check`: 0256 (admin A4, applied after 0268 in production) drops it
 * and adds `billing_accounts_plan_fkey`; 0268 adds the CHECK only where that FK is absent. By
 * filename 0268 is the last writer, so the CHECK was probed and deploy-prod refused e2d10f7d.
 */
export const SUPERSEDED_TARGETS: Record<string, string> = {
  'constraint:billing_accounts_plan_check': 'constraint:billing_accounts_plan_fkey',
  // 0408 drops 0245's one-grant-a-month index and makes the same guarantee on account_grant.
  'index:credit_ledger_one_account_grant_per_period_idx': 'index:credit_ledger_one_account_grant_idx',
  // 0533 (CVL-646) adds two grants to the worker that 0529's exact probe (frozen, applied) counts as drift; 0533's
  // probe checks the combined surface exactly instead.
  'grant:cvl_ask_worker:exact': 'grant:cvl_ask_worker:0544',
  // 0544 (CVL-645) widens the worker's surface again: its exact probe checks 0529 + 0533 + 0544, so 0533's (frozen,
  // applied) counts the new columns as drift; and 0529's whole-ACL probe (frozen) is replaced by 0544's with lease_until.
  'grant:cvl_ask_worker:0533': 'grant:cvl_ask_worker:0544',
  'grant:ask_steps:whole-acl': 'grant:ask_steps:whole-acl:0544',
};

export function resolvedProbes(dir: string = MIGRATIONS_DIR): ResolvedProbe[] {
  const byTarget = new Map<string, ResolvedProbe>();
  for (const { file, probes } of deriveAll(dir)) {
    for (const p of probes) byTarget.set(p.target, { ...p, file });
  }
  const absentTables = new Set(
    [...byTarget.values()]
      .filter((p) => p.kind === 'absent-table')
      .map((p) => p.target.slice('table:'.length)),
  );
  for (const [key, p] of [...byTarget]) {
    if (p.onTable && absentTables.has(p.onTable)) byTarget.delete(key);
  }
  for (const [gone, replacement] of Object.entries(SUPERSEDED_TARGETS)) {
    if (byTarget.has(replacement)) byTarget.delete(gone);
  }
  return [...byTarget.values()];
}

/** One `select` the deploy desk runs against the target database. Every column must be true. */
export function parityQuery(dir: string = MIGRATIONS_DIR): { sql: string; labels: string[] } {
  const labels: string[] = [];
  const columns: string[] = [];
  for (const p of resolvedProbes(dir)) {
    const c = `c${columns.length}`;
    labels.push(`${c} = ${p.file} [${p.kind}] ${p.sql}`);
    columns.push(`(${p.sql}) as ${c}`);
  }
  return { sql: `select ${columns.join(', ')};`, labels };
}

export function report(dir: string = MIGRATIONS_DIR): string {
  const all = deriveAll(dir);
  const gaps = coverageGaps(dir);
  const { sql, labels } = parityQuery(dir);
  const lines = [
    `${all.length} migrations · ${labels.length} probes derived`,
    '',
    'DECLARED AS CARRYING NO SCHEMA CLAIM (printed, never silently skipped):',
    ...Object.entries(NO_SCHEMA_CLAIM).map(([f, why]) => `  ${f}\n    ${why}`),
    '',
    gaps.length
      ? `UNCOVERED — no probe and no declaration, FIX BEFORE DEPLOYING:\n${gaps.map((g) => `  ${g}`).join('\n')}`
      : 'UNCOVERED: none.',
    '',
    'Run this against the target database — every column must be true:',
    '',
    sql,
    '',
    ...labels.map((l) => `  ${l}`),
    '',
    'Any false = DO NOT DEPLOY. Apply the migration first, then re-check.',
  ];
  return lines.join('\n');
}
