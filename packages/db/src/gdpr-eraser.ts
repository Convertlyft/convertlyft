import type { PgDriver } from './driver';
import { discoverTables, executablePlan, EXPORT_OMIT, superAdmin, type PlanStep } from './gdpr';
import { discoverShopperTables, SHOPPER_PLAN, type ShopperTable } from './shopify-shopper';

/**
 * `cvl_eraser` (0308, owner Q33 = A, 2026-10-14): the database role the quiet-account eraser
 * connects as, and nothing else does. lifecycle-email's own role (`cvl_cron`) holds nothing on the
 * admin tables or on most of what an erase removes, so runGdpr could never run on it.
 *
 * WHAT THE ROLE HOLDS IS DERIVED, NOT LISTED. `eraserGrants` reads the erase plan this database
 * runs (gdpr-plan.ts TABLE_PLAN through executablePlan) and the fixed reads around it
 * (ERASER_LOOKUPS) and says, column by column, what runGdpr needs:
 *   - every step counts its rows (countPlan)  → SELECT on the columns it matches on;
 *   - erase                                   → DELETE;
 *   - anonymise                               → UPDATE on the columns it overwrites, SELECT on the
 *                                               columns its expressions read;
 *   - scrub_array                             → UPDATE and SELECT on the array column;
 *   - redact (admin_audit)                    → SELECT (id, redacted_at) and EXECUTE on
 *                                               admin_private.admin_audit_redact.
 * Never a table-wide SELECT: an erase deletes api_tokens and seo_site_access rows, it never reads
 * their secrets. packages/db/tests/cvl-eraser-0308.test.ts holds the role to exactly this, so a
 * table added to TABLE_PLAN fails CI until a migration grants it.
 */
export const ERASER_ROLE = 'cvl_eraser';

export interface TableGrant {
  select: string[];
  insert: string[];
  update: string[];
  delete: boolean;
}

/** The reads and the writes runGdpr makes outside the plan's steps (gdpr.ts, gdpr-run.ts, erase-owed.ts). */
export const ERASER_LOOKUPS: Record<string, Partial<Pick<TableGrant, 'select' | 'insert' | 'update'>>> = {
  // resolveScope: the account, its owner, its sites, the owner's other accounts.
  'public.billing_accounts': { select: ['id', 'owner_user_id', 'stripe_customer_id'] },
  'public.workspaces': { select: ['id', 'billing_account_id', 'stripe_customer_id'] },
  // superAdmin (the actor), resolveScope (an owner who is an active admin is refused).
  'public.admin_users': { select: ['user_id', 'email', 'role', 'revoked_at'] },
  // resolveScope: the credentials whose api_audit/api_quota rows go.
  'public.api_tokens': { select: ['token_id', 'workspace_id', 'created_by'] },
  // outsideTargets: spider runs, screenshot objects, Pipedream connections.
  'public.seo_audit_runs': { select: ['workspace_id', 'task_id'] },
  'spider.runs': { select: ['id', 'tenant'] },
  'public.screenshots': { select: ['workspace_id', 'storage_path'] },
  'public.connections': { select: ['workspace_id', 'pipedream_account_id'] },
  // writeAudit: every run's rows (insert … returning id); redact reads which rows are done.
  'public.admin_audit': {
    select: ['id', 'redacted_at'],
    insert: ['actor_id', 'actor_email', 'action', 'target_type', 'target_id', 'before', 'after', 'reason', 'outcome', 'related_id', 'user_agent'],
  },
  // CVL-499 S1c (0501): the cleanup the erase owes, queued in its transaction (insert … returning id) and settled
  // after its one try (update … where id, attempts + 1).
  'public.erase_owed': {
    select: ['id', 'attempts'],
    insert: ['kind', 'subject', 'audit_id'],
    update: ['attempts', 'last_error', 'done_at'],
  },
};

/** Functions the erase calls: the one way to change an admin_audit row (0253), and the owner's
 *  address for resolveScope (0308; the applying role cannot grant USAGE on schema auth). */
export const ERASER_FUNCTIONS = ['admin_private.admin_audit_redact(uuid,uuid)', 'admin_private.gdpr_user_email(uuid)'] as const;

const quoted = /'(?:[^']|'')*'/g;

/** Columns of the table an anonymise expression reads (string literals left out). */
function columnsRead(expr: string, columns: readonly string[]): string[] {
  const words = new Set(expr.replace(quoted, ' ').match(/[a-z_][a-z0-9_]*/gi) ?? []);
  return columns.filter((c) => words.has(c));
}

/** table → what the eraser needs on it, for this database's plan. Sorted, deduplicated. */
export function eraserGrants(steps: readonly PlanStep[], existing?: ReadonlySet<string>): Record<string, TableGrant> {
  const acc = new Map<string, { select: Set<string>; insert: Set<string>; update: Set<string>; delete: boolean }>();
  const at = (t: string) => {
    let g = acc.get(t);
    if (!g) acc.set(t, (g = { select: new Set(), insert: new Set(), update: new Set(), delete: false }));
    return g;
  };
  for (const step of steps) {
    const g = at(step.table);
    for (const col of Object.values(step.match)) g.select.add(col);
    if (step.action === 'erase') g.delete = true;
    if (step.action === 'scrub_array') for (const col of Object.values(step.match)) g.update.add(col);
    if (step.action === 'anonymise') {
      for (const [col, expr] of Object.entries(step.set ?? {})) {
        g.update.add(col);
        for (const c of columnsRead(expr, Object.keys(step.types))) g.select.add(c);
      }
    }
  }
  for (const [table, need] of Object.entries(ERASER_LOOKUPS)) {
    if (existing && !existing.has(table)) continue;
    const g = at(table);
    for (const c of need.select ?? []) g.select.add(c);
    for (const c of need.insert ?? []) g.insert.add(c);
    for (const c of need.update ?? []) g.update.add(c);
  }
  const sort = (s: Set<string>) => [...s].sort();
  return Object.fromEntries(
    [...acc.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([t, g]) => [t, { select: sort(g.select), insert: sort(g.insert), update: sort(g.update), delete: g.delete }]),
  );
}

/**
 * The per-shopper erase and export (shopify-shopper.ts; Shopify's customers/redact and
 * customers/data_request, 0337). The GDPR role owns both: on each table the shopper plan
 * deletes from (detached events_v2 partitions included) it reads every column but the
 * EXPORT_OMIT secrets, which the export returns and the erase matches on, and it may delete.
 * On a scrubbed sketch (admin_hourly; rollup_hour.ids and rollup_session_hour.ids, CVL-888) it reads the site and the column and rewrites the column; on the slow-load
 * samples (rollup_hour.latest, R-S6-02) it reads the site, grain and hour and rewrites the samples.
 */
export function shopperGrants(found: readonly ShopperTable[]): Record<string, TableGrant> {
  const byTable = new Map(found.map((t) => [t.table, t]));
  const out: Record<string, TableGrant> = {};
  const at = (t: string) => (out[t] ??= { select: [], insert: [], update: [], delete: false });
  const erased = [
    ...found.filter((t) => t.detachedEvents && t.columns.includes('visitor_id')).map((t) => t.table),
    ...SHOPPER_PLAN.filter((e) => e.action === 'erase').map((e) => e.table),
  ];
  for (const table of erased) {
    const t = byTable.get(table);
    if (!t) continue;
    const g = at(table);
    g.select = t.allColumns.filter((c) => !EXPORT_OMIT.test(c));
    g.delete = true;
  }
  for (const e of SHOPPER_PLAN.filter((x) => x.action === 'scrub_hash')) {
    if (!byTable.has(e.table)) continue;
    const g = at(e.table);
    g.select.push('workspace_id', e.column);
    g.update.push(e.column);
  }
  // R-S6-02: the sample scrub reads the site, grain and hour it is bounded by, and rewrites the samples. Its table
  // holds no visitor key (the samples carry the session inside jsonb), so it is not among `found`.
  for (const e of SHOPPER_PLAN.filter((x) => x.action === 'scrub_sample')) {
    const g = at(e.table);
    g.select.push('workspace_id', 'grain', ...(e.whole ? [] : ['hour']), e.column); // CVL-839 P1b: a whole step reads no hour
    g.update.push(e.column);
  }
  // CVL-839 P1b: two sample steps (two grains) rewrite the same column; each column is granted once.
  for (const g of Object.values(out)) g.update = [...new Set(g.update)];
  return out;
}

/** Two derived grant sets as one. Sorted, deduplicated. */
export function mergeGrants(...sets: Record<string, TableGrant>[]): Record<string, TableGrant> {
  const acc: Record<string, TableGrant> = {};
  for (const set of sets) {
    for (const [t, g] of Object.entries(set)) {
      const a = (acc[t] ??= { select: [], insert: [], update: [], delete: false });
      a.select.push(...g.select);
      a.insert.push(...g.insert);
      a.update.push(...g.update);
      a.delete ||= g.delete;
    }
  }
  const sort = (xs: string[]) => [...new Set(xs)].sort();
  return Object.fromEntries(
    Object.entries(acc).sort(([a], [b]) => a.localeCompare(b))
      .map(([t, g]) => [t, { select: sort(g.select), insert: sort(g.insert), update: sort(g.update), delete: g.delete }]),
  );
}

/** Everything the GDPR role holds on this database: the workspace/person erase and the shopper's. */
export async function eraserDerived(db: PgDriver): Promise<Record<string, TableGrant>> {
  const found = await discoverTables(db);
  return mergeGrants(
    eraserGrants(executablePlan(found), new Set(found.map((t) => t.table))),
    shopperGrants(await discoverShopperTables(db)),
  );
}

/** What the connected role is missing to run the erase on this database. Empty = ready. */
/** `role` (CVL-388): ask about that role from another session (record-applied-migration, as postgres); else the connection's own. */
export async function eraserMissing(db: PgDriver, role?: string): Promise<string[]> {
  // has_*_privilege(role, …) when a role is named: `as(n)` is that role's parameter, never spliced.
  const as = (n: number) => (role === undefined ? '' : `$${n}::name, `);
  const grants = await eraserDerived(db);
  const checks: { t: string; c: string | null; p: string }[] = [];
  for (const [t, g] of Object.entries(grants)) {
    for (const c of g.select) checks.push({ t, c, p: 'SELECT' });
    for (const c of g.insert) checks.push({ t, c, p: 'INSERT' });
    for (const c of g.update) checks.push({ t, c, p: 'UPDATE' });
    if (g.delete) checks.push({ t, c: null, p: 'DELETE' });
  }
  const schemas = [...new Set([...Object.keys(grants), ...ERASER_FUNCTIONS].map((n) => n.split('.')[0]!))].sort();
  const noUsage = await db.query<{ s: string }>(
    `select s from unnest($1::text[]) s where not has_schema_privilege(${as(2)}s, 'USAGE')`, role === undefined ? [schemas] : [schemas, role],
  );
  // CASE, not AND: without USAGE on the schema even naming the table (::regclass) is refused.
  const rows = await db.query<{ t: string; c: string | null; p: string }>(
    `select x.t, x.c, x.p from unnest($1::text[], $2::text[], $3::text[]) as x(t, c, p)
      where case when not has_schema_privilege(${as(4)}split_part(x.t, '.', 1), 'USAGE') then false
                 when x.c is null then not has_table_privilege(${as(4)}x.t::regclass, x.p)
                 else not has_column_privilege(${as(4)}x.t::regclass, x.c, x.p) end`,
    [checks.map((k) => k.t), checks.map((k) => k.c), checks.map((k) => k.p), ...(role === undefined ? [] : [role])],
  );
  const fns = await db.query<{ f: string }>(
    `select f from unnest($1::text[]) f
      where case when not has_schema_privilege(${as(2)}split_part(f, '.', 1), 'USAGE') then false
                 when to_regprocedure(f) is null then true
                 else not has_function_privilege(${as(2)}to_regprocedure(f), 'EXECUTE') end`,
    role === undefined ? [[...ERASER_FUNCTIONS]] : [[...ERASER_FUNCTIONS], role],
  );
  return [
    ...noUsage.map((r) => `USAGE on schema ${r.s}`),
    ...rows.map((r) => `${r.p}${r.c ? `(${r.c})` : ''} on ${r.t}`),
    ...fns.map((r) => `EXECUTE on ${r.f}`),
  ];
}

export interface EraserEnv {
  GDPR_SYSTEM_ACTOR_ID?: string;
  CVL_ERASER_DATABASE_URL?: string;
}

/**
 * The quiet-account eraser's connection, or null — and null means the sweep is handed no eraser,
 * so it tells no one and dates no one (lifecycle-email-sweep.ts: "withheld"): a notice must never
 * promise a deletion that cannot run. Null when the actor id or CVL_ERASER_DATABASE_URL is unset,
 * when that connection cannot run the whole erase (eraserMissing), or when the actor is not a
 * live super_admin there.
 */
export async function openEraser(
  env: EraserEnv,
  deps: {
    open: (url: string) => Promise<PgDriver>;
    log: (line: string) => void;
    /** CVL-388: told why the eraser is off, so the job can say so in its run marker and page (0397's gap ran 'ok'). */
    onOff?: (why: string) => void;
  },
): Promise<{ db: PgDriver; actorId: string } | null> {
  const actorId = env.GDPR_SYSTEM_ACTOR_ID?.trim() || null;
  const url = env.CVL_ERASER_DATABASE_URL?.trim() || null;
  const off = (why: string) => {
    deps.log(`lifecycle-email: quiet-account eraser OFF (${why}): quiet accounts are counted, not told or erased`);
    deps.onOff?.(why);
    return null;
  };
  if (!actorId) return off('GDPR_SYSTEM_ACTOR_ID unset');
  if (!url) return off('CVL_ERASER_DATABASE_URL unset');
  let db: PgDriver;
  try {
    db = await deps.open(url);
  } catch (error) {
    return off(`cannot connect: ${String(error).slice(0, 200)}`);
  }
  try {
    const missing = await eraserMissing(db);
    if (missing.length > 0) {
      await db.close();
      return off(`the eraser connection lacks ${missing.length} privilege(s): ${missing.slice(0, 5).join('; ')}`);
    }
    if (!(await superAdmin(db, actorId))) {
      await db.close();
      return off(`${actorId} is not a current super_admin`);
    }
  } catch (error) {
    await db.close().catch(() => {});
    return off(`readiness check failed: ${String(error).slice(0, 200)}`);
  }
  deps.log(`lifecycle-email: quiet-account eraser ready: acts as admin ${actorId} on its own connection`);
  return { db, actorId };
}
