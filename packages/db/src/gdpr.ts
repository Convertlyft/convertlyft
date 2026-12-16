import type { PgDriver } from './driver';
import { FIRST_TOUCH_FLAG_COLUMN, withFirstTouch } from './events-store';
import {
  DETACHED_EVENTS_PATTERN, KEY_COLUMNS, KEY_PARENTS, TABLE_PLAN, UNPLANNED_SCHEMAS,
  type IdKind, type TablePlan,
} from './gdpr-plan';

/**
 * The database half of the GDPR CLI (admin module A10; decisions §6.4, R24).
 * scripts/gdpr.ts is the entry point; gdpr-run.ts puts the audit rows and the
 * outside systems around what is here. Everything here is plain SQL on one
 * PgDriver, so the pglite tests run exactly what production would.
 */

export interface PersonalTable {
  table: string;
  /** Columns that name a workspace, a person or an account (by name or by FK). */
  keyColumns: string[];
  /** Every column's type, for choosing the cast a match needs. */
  types: Record<string, string>;
  /** A partition pg_partman detached from events_v2 (planned by rule). */
  detachedEvents: boolean;
}

/** Every table in the database that can hold a workspace's or a person's rows.
 *  Read from the catalogue at run time, so a table added later is seen. */
export async function discoverPersonalTables(db: PgDriver): Promise<PersonalTable[]> {
  return (await discoverTables(db)).filter((t) => t.keyColumns.length > 0);
}

/** Every user table (partitions excluded), personal or not. */
export async function discoverTables(db: PgDriver): Promise<PersonalTable[]> {
  const rows = await db.query<{ t: string; c: string; ty: string; fk: boolean }>(
    `select n.nspname || '.' || c.relname as t, a.attname as c, format_type(a.atttypid, a.atttypmod) as ty,
            exists (select 1 from pg_constraint k
                     where k.contype = 'f' and k.conrelid = c.oid and a.attnum = any (k.conkey)
                       and k.confrelid::regclass::text = any ($2::text[])) as fk
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where c.relkind in ('r', 'p') and not c.relispartition
        and n.nspname <> all ($1::text[]) and n.nspname not like 'pg\\_%'
      order by 1, a.attnum`,
    [UNPLANNED_SCHEMAS, KEY_PARENTS.map((p) => p.replace(/^public\./, ''))],
  );
  const byTable = new Map<string, PersonalTable>();
  const keyNames = new Set<string>(KEY_COLUMNS);
  for (const r of rows) {
    let t = byTable.get(r.t);
    if (!t) {
      t = { table: r.t, keyColumns: [], types: {}, detachedEvents: DETACHED_EVENTS_PATTERN.test(r.t) };
      byTable.set(r.t, t);
    }
    t.types[r.c] = r.ty;
    if (keyNames.has(r.c) || r.fk) t.keyColumns.push(r.c);
  }
  return [...byTable.values()];
}

/** Personal tables no TABLE_PLAN entry (or rule) decides. Sorted. */
export function unplannedTables(found: readonly PersonalTable[]): string[] {
  const planned = new Set(TABLE_PLAN.map((e) => e.table));
  return found.filter((t) => t.keyColumns.length > 0 && !t.detachedEvents && !planned.has(t.table)).map((t) => t.table).sort();
}

export interface PlanStep extends TablePlan {
  types: Record<string, string>;
}

/** The plan this database runs: every TABLE_PLAN entry whose table exists, plus
 *  one erase per detached events_v2 partition. */
export function executablePlan(found: readonly PersonalTable[]): PlanStep[] {
  const byName = new Map(found.map((t) => [t.table, t]));
  const steps: PlanStep[] = [];
  for (const entry of TABLE_PLAN) {
    const t = byName.get(entry.table);
    if (t) steps.push({ ...entry, types: t.types });
  }
  for (const t of found) {
    if (t.detachedEvents && t.types.workspace_id) {
      steps.push({ table: t.table, action: 'erase', match: { workspace: 'workspace_id' }, why: 'events_v2 partition detached at 12 months (0015); not reached through the parent', types: t.types });
    }
  }
  return steps;
}

// ── scope ────────────────────────────────────────────────────────────────────

export interface Scope {
  mode: 'account' | 'workspace';
  /** The id named on the command line. */
  target: string;
  workspaceIds: string[];
  userIds: string[];
  accountIds: string[];
  /** Lower-cased. Held in memory only: never written to admin_audit. */
  emails: string[];
  credentials: string[];
}

export type ScopeResult = { ok: true; scope: Scope } | { ok: false; refused: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * account: a billing account, its owner and every workspace on it (account
 * termination). workspace: one site; no person, account or outside identity.
 */
export async function resolveScope(db: PgDriver, target: { account?: string; workspace?: string }): Promise<ScopeResult> {
  const id = (target.account ?? target.workspace ?? '').toLowerCase();
  if (!UUID_RE.test(id)) return { ok: false, refused: 'the target must be a uuid' };
  let scope: Scope;
  if (target.account) {
    const acct = await db.query<{ owner: string | null }>('select owner_user_id::text as owner from billing_accounts where id = $1', [id]);
    if (acct.length === 0) return { ok: false, refused: `no billing account ${id}` };
    const owner = acct[0]!.owner;
    const wss = await db.query<{ id: string }>('select id::text as id from workspaces where billing_account_id = $1 order by id', [id]);
    const userIds = owner ? [owner] : [];
    if (owner) {
      const other = await db.query<{ id: string }>('select id::text as id from billing_accounts where owner_user_id = $1 and id <> $2', [owner, id]);
      if (other.length > 0) return { ok: false, refused: `the owner also owns billing account(s) ${other.map((r) => r.id).join(', ')}: terminate those first` };
      const admin = await db.query<{ n: number }>('select count(*)::int as n from admin_users where user_id = $1 and revoked_at is null', [owner]);
      if (admin[0]!.n > 0) return { ok: false, refused: 'the owner is an active admin: revoke the admin row first' };
    }
    const emails = owner
      // Through 0308's function, not auth.users: the eraser's role (cvl_eraser) has no USAGE on schema auth.
      ? (await db.query<{ email: string | null }>('select lower(admin_private.gdpr_user_email($1::uuid)) as email', [owner])).flatMap((r) => (r.email ? [r.email] : []))
      : [];
    scope = { mode: 'account', target: id, workspaceIds: wss.map((r) => r.id), userIds, accountIds: [id], emails, credentials: [] };
  } else {
    const ws = await db.query<{ id: string }>('select id::text as id from workspaces where id = $1', [id]);
    if (ws.length === 0) return { ok: false, refused: `no workspace ${id}` };
    scope = { mode: 'workspace', target: id, workspaceIds: [id], userIds: [], accountIds: [], emails: [], credentials: [] };
  }
  const tokens = await db.query<{ token_id: string }>(
    'select token_id from api_tokens where workspace_id = any($1::uuid[]) or created_by = any($2::uuid[])',
    [scope.workspaceIds, scope.userIds],
  );
  scope.credentials = [
    ...tokens.map((t) => `pat:${t.token_id}`),
    ...scope.workspaceIds.flatMap((w) => [`sk:${w}`, `session:${w}`]),
  ];
  return { ok: true, scope };
}

function idsFor(scope: Scope, kind: IdKind): string[] {
  switch (kind) {
    case 'workspace': return scope.workspaceIds;
    case 'user': return scope.userIds;
    case 'account': return scope.accountIds;
    case 'email': return scope.emails;
    case 'credential': return scope.credentials;
  }
}

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
const quoteTable = (table: string) => table.split('.').map(quoteIdent).join('.');

/** The WHERE that picks a step's rows, or null when the scope has no ids of
 *  any kind the step matches on (a workspace erase never matches by person). */
export function whereFor(step: PlanStep, scope: Scope): { sql: string; params: unknown[] } | null {
  const parts: string[] = [];
  const params: unknown[] = [];
  for (const [kind, col] of Object.entries(step.match) as [IdKind, string][]) {
    const ids = idsFor(scope, kind);
    if (ids.length === 0) continue;
    params.push(ids);
    const n = params.length;
    const ty = step.types[col] ?? 'text';
    // An array column (seo_briefs.notify_requested_by): a row matches when it holds any of the ids.
    if (ty === 'uuid[]') parts.push(`${quoteIdent(col)} && $${n}::uuid[]`);
    else if (kind === 'email') parts.push(`lower(${quoteIdent(col)}) = any($${n}::text[])`);
    else if (ty === 'uuid') parts.push(`${quoteIdent(col)} = any($${n}::uuid[])`);
    else if (kind === 'credential') parts.push(`${quoteIdent(col)} = any($${n}::text[])`);
    // A uuid kept as text (spider tenant, corpus workspace_id): compared lower-case, as Postgres prints uuids.
    else parts.push(`lower(${quoteIdent(col)}::text) = any($${n}::text[])`);
  }
  return parts.length === 0 ? null : { sql: parts.join(' or '), params };
}

export interface StepCount {
  table: string;
  action: TablePlan['action'];
  count: number;
  why: string;
}

/** Rows each step would touch. */
export async function countPlan(db: PgDriver, steps: readonly PlanStep[], scope: Scope): Promise<StepCount[]> {
  const out: StepCount[] = [];
  for (const step of steps) {
    const where = whereFor(step, scope);
    const count = where
      ? (await db.query<{ n: number }>(`select count(*)::int as n from ${quoteTable(step.table)} where ${where.sql}`, where.params))[0]!.n
      : 0;
    out.push({ table: step.table, action: step.action, count, why: step.why });
  }
  return out;
}

/**
 * The erase, inside the caller's transaction. Workspaces first (cascades and
 * the append-only "parent is gone" guards), then every step in plan order.
 * Throws — rolling everything back — if any erase step still matches a row.
 */
export async function eraseDb(tx: PgDriver, steps: readonly PlanStep[], scope: Scope, actorId: string): Promise<StepCount[]> {
  for (const step of steps) {
    const where = whereFor(step, scope);
    if (!where) continue;
    const table = quoteTable(step.table);
    if (step.action === 'erase') {
      await tx.exec(`delete from ${table} where ${where.sql}`, where.params);
    } else if (step.action === 'anonymise') {
      const set = Object.entries(step.set ?? {}).map(([c, v]) => `${quoteIdent(c)} = ${v}`).join(', ');
      await tx.exec(`update ${table} set ${set} where ${where.sql}`, where.params);
    } else if (step.action === 'scrub_array') {
      for (const [kind, col] of Object.entries(step.match) as [IdKind, string][]) {
        const ids = idsFor(scope, kind);
        if (ids.length === 0) continue;
        await tx.exec(
          `update ${table} set ${quoteIdent(col)} = array(select x from unnest(${quoteIdent(col)}) x where x <> all($1::uuid[])) where ${quoteIdent(col)} && $1::uuid[]`,
          [ids],
        );
      }
    } else if (step.action === 'redact') {
      const ids = await tx.query<{ id: string }>(`select id::text as id from ${table} where (${where.sql}) and redacted_at is null`, where.params);
      for (const r of ids) await tx.query('select admin_private.admin_audit_redact($1::uuid, $2::uuid)', [r.id, actorId]);
    }
  }
  const after = await countPlan(tx, steps, scope);
  const left = after.filter((c) => (c.action === 'erase' || c.action === 'scrub_array') && c.count > 0);
  if (left.length > 0) {
    throw new Error(`erase incomplete, rolled back: ${left.map((c) => `${c.table}=${c.count}`).join(', ')}`);
  }
  return after;
}

/** Columns never copied into an export: secrets and their hashes. */
export const EXPORT_OMIT = /(secret|hash|sealed|password|^token$|^public_key$)/i;

/** Every row the plan matches, per table (a table's entries merged), secrets left out. */
export async function exportRows(db: PgDriver, steps: readonly PlanStep[], scope: Scope): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  const tables = [...new Set(steps.map((s) => s.table))];
  for (const table of tables) {
    const mine = steps.filter((s) => s.table === table);
    // Each step's match, OR-ed: two steps may match the same kind of id on different columns
    // (seo_briefs: notify_requested_by and notify_email_requested_by), so they are never merged by key.
    const parts: string[] = [];
    const params: unknown[] = [];
    for (const step of mine) {
      const w = whereFor(step, scope);
      if (!w) continue;
      const shift = params.length;
      parts.push(`(${w.sql.replace(/\$(\d+)/g, (_, n) => `$${Number(n) + shift}`)})`);
      params.push(...w.params);
    }
    if (parts.length === 0) continue;
    // CVL-442 S3: an event row (events_v2, or a partition detached after 0449) is returned as it was stored
    // before the flag: its first_touch put back from the visitor, the flag column left out.
    const flagged = FIRST_TOUCH_FLAG_COLUMN in mine[0]!.types;
    const cols = Object.keys(mine[0]!.types).filter((c) => !EXPORT_OMIT.test(c) && !(flagged && c === FIRST_TOUCH_FLAG_COLUMN))
      .map((c) => (flagged && c === 'properties' ? `(${withFirstTouch('t')}) as "properties"` : quoteIdent(c))).join(', ');
    const rows = await db.query<unknown>(`select ${cols} from ${quoteTable(table)} t where ${parts.join(' or ')}`, params);
    if (rows.length > 0) out[table] = rows;
  }
  return out;
}

/** The person's GoTrue row (auth.users), credentials and tokens left out. */
export async function exportPerson(db: PgDriver, userIds: readonly string[]): Promise<Record<string, unknown>[]> {
  if (userIds.length === 0) return [];
  const rows = await db.query<Record<string, unknown>>('select * from auth.users where id = any($1::uuid[])', [userIds]);
  return rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !EXPORT_OMIT.test(k) && !/token/i.test(k))));
}

// ── outside systems: what the database knows about them ─────────────────────

export interface OutsideTargets {
  stripeCustomers: string[];
  /** Spider runs to delete, by tenant (the workspace id). */
  spiderRuns: { ws: string; runId: string }[];
  /** CVL-461 S41: tenants whose kept crawl summaries (spider.run_summaries) the spider erases, runs or not. */
  spiderSummaryTenants: string[];
  /** Objects in the private `screenshots` bucket (0028). */
  screenshotPaths: string[];
  /** Objects under `<workspace_id>/` in the private `replays` bucket; filled by
   *  gdpr-run.ts from Storage's own listing (the database holds no list of them). */
  replayPaths: string[];
  /** false when Storage could not be listed (not configured). */
  replaysListed: boolean;
  /** Objects under `<workspace_id>/` in the private `reviews` bucket (0489), listed the same way. */
  reviewPaths: string[];
  reviewsListed: boolean;
  /** Pipedream-held connections: counted, revoked by hand (no API here). */
  pipedreamConnections: number;
  mauticEmails: string[];
  gotrueUsers: string[];
}

export async function outsideTargets(db: PgDriver, scope: Scope): Promise<OutsideTargets> {
  const ws = scope.workspaceIds;
  const runs = await db.query<{ ws: string; run_id: string }>(
    `select workspace_id::text as ws, task_id as run_id from seo_audit_runs where workspace_id = any($1::uuid[]) and task_id is not null`,
    [ws],
  );
  const hot = (await db.query<{ t: string | null }>(`select to_regclass('spider.runs')::text as t`))[0]!.t;
  if (hot) {
    runs.push(...await db.query<{ ws: string; run_id: string }>(
      `select lower(tenant) as ws, id as run_id from spider.runs where lower(tenant) = any($1::text[])`, [ws],
    ));
  }
  const seen = new Set<string>();
  const spiderRuns = runs.filter((r) => !seen.has(r.run_id) && seen.add(r.run_id)).map((r) => ({ ws: r.ws, runId: r.run_id }));
  // CVL-461 S41: summaries outlive their runs (retention), so they are found by tenant, not through a run.
  const kept = (await db.query<{ t: string | null }>(`select to_regclass('spider.run_summaries')::text as t`))[0]!.t;
  const spiderSummaryTenants = kept
    ? (await db.query<{ ws: string }>(`select distinct lower(tenant) as ws from spider.run_summaries where lower(tenant) = any($1::text[]) order by 1`, [ws])).map((r) => r.ws)
    : [];
  const shots = await db.query<{ p: string }>(
    'select storage_path as p from screenshots where workspace_id = any($1::uuid[]) and storage_path is not null order by 1', [ws],
  );
  const pd = await db.query<{ n: number }>(
    'select count(*)::int as n from connections where workspace_id = any($1::uuid[]) and pipedream_account_id is not null', [ws],
  );
  const stripe = scope.mode === 'account'
    ? await db.query<{ id: string }>(
      `select distinct id from (
         select stripe_customer_id as id from billing_accounts where id = any($1::uuid[])
         union select stripe_customer_id from workspaces where id = any($2::uuid[])) s
        where id is not null order by 1`,
      [scope.accountIds, ws],
    )
    : [];
  return {
    stripeCustomers: stripe.map((r) => r.id),
    spiderRuns,
    spiderSummaryTenants,
    screenshotPaths: shots.map((r) => r.p),
    replayPaths: [],
    replaysListed: true,
    reviewPaths: [],
    reviewsListed: true,
    pipedreamConnections: pd[0]!.n,
    mauticEmails: scope.mode === 'account' ? scope.emails : [],
    gotrueUsers: scope.mode === 'account' ? scope.userIds : [],
  };
}

// ── admin_audit ──────────────────────────────────────────────────────────────

export interface AuditRow {
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  before?: unknown;
  after?: unknown;
  reason: string | null;
  outcome: 'ok' | 'refused' | 'intent' | 'failed';
  relatedId?: string | null;
}

/** One admin_audit row (0253: append-only, kept forever). Never carries a
 *  person's address or name: before/after hold ids and counts only, because
 *  the redaction function can null actor_email/ip/user_agent and nothing else. */
export async function writeAudit(db: PgDriver, row: AuditRow): Promise<string> {
  const rows = await db.query<{ id: string }>(
    `insert into admin_audit (actor_id, actor_email, action, target_type, target_id, before, after, reason, outcome, related_id, user_agent)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, 'scripts/gdpr.ts')
     returning id::text as id`,
    [row.actorId, row.actorEmail, row.action, row.targetType, row.targetId,
      row.before === undefined ? null : JSON.stringify(row.before),
      row.after === undefined ? null : JSON.stringify(row.after),
      row.reason, row.outcome, row.relatedId ?? null],
  );
  return rows[0]!.id;
}

/**
 * The system admin the quiet-account eraser acts as (0307, owner Q25 = B): system@convertlyft.example,
 * "System (automatic)", super_admin, and unable to sign in. Railway's lifecycle-email service
 * carries it as GDPR_SYSTEM_ACTOR_ID; every admin_audit row of an automatic erase names it.
 */
export const GDPR_SYSTEM_ACTOR_ID = '50bddba6-e05f-4d83-8982-c52f6e20d1bf';

/** The actor must be a current super_admin (0253 admin_users); 0307's system admin is one. */
export async function superAdmin(db: PgDriver, actorId: string): Promise<{ email: string } | null> {
  if (!UUID_RE.test(actorId)) return null;
  const rows = await db.query<{ email: string }>(
    `select email from admin_users where user_id = $1 and role = 'super_admin' and revoked_at is null`, [actorId],
  );
  return rows[0] ?? null;
}
