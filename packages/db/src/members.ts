import type { PgDriver } from './driver';

/**
 * Auth-bound membership (CVL-64 / S1). workspace_members rows carry EITHER a
 * user_id (bound to auth.users — grants access) or a legacy email (0007-era
 * link invites — grants NOTHING since the account cutover). Roles:
 * owner (full) / member (read-only, migration-only this phase).
 *
 * auth.users reads/writes here serve the LOCAL auth provider and tests; in
 * production Supabase Auth (GoTrue) owns that table and only the SELECTs run.
 */

export type MemberRole = 'owner' | 'admin' | 'member';

const ROLES: readonly string[] = ['owner', 'admin', 'member'] satisfies MemberRole[];
const isRole = (role: unknown): role is MemberRole => typeof role === 'string' && ROLES.includes(role);

/**
 * WHAT THE READ-ONLY MEMBERSHIP LOOKUPS ACTUALLY NEED: a way to run a query.
 *
 * Declared narrowly rather than taking the full `PgDriver`, exactly as
 * `api-tokens.ts`'s `TokenStore` and `insight/mark.ts`'s `MarkDriver` already
 * are, and for the same reason: `apps/connect-server` deliberately declares a
 * driver WITHOUT `close` (`lib/connections-store.ts` says why — it does not own
 * the pool lifecycle, the server does), and Phase 2 needs that service to reuse
 * `getMembershipRole` rather than write a second membership query that can
 * drift from this one. Narrowing is safe for every existing caller: a full
 * `PgDriver` still satisfies it.
 */
export interface MemberStore {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface AuthUserRow {
  id: string;
  email: string;
  encrypted_password: string | null;
}

export async function findAuthUserByEmail(
  db: PgDriver,
  email: string,
): Promise<AuthUserRow | null> {
  const rows = await db.query<AuthUserRow>(
    'SELECT id, email, encrypted_password FROM auth.users WHERE lower(email) = lower($1)',
    [email],
  );
  return rows[0] ?? null;
}

export interface AuthAccountRow {
  id: string;
  email: string;
  /** null while the address is unproved. Open signup (DESIGN.md §7.3) creates
   *  the row in that state and provisions nothing until it is stamped. */
  emailConfirmedAt: string | null;
}

/**
 * The account behind an address, with its confirmation state — a SELECT, which
 * is the only thing this module does to `auth.users` in production (GoTrue owns
 * the writes there). Signup needs it to answer identically for a fresh address
 * and a taken one without asking the provider, which would leak the answer
 * through a status code.
 */
export async function findAuthAccountByEmail(
  db: MemberStore,
  email: string,
): Promise<AuthAccountRow | null> {
  const rows = await db.query<{ id: string; email: string; email_confirmed_at: string | null }>(
    'SELECT id, email, email_confirmed_at FROM auth.users WHERE lower(email) = lower($1)',
    [email],
  );
  const row = rows[0];
  return row ? { id: row.id, email: row.email, emailConfirmedAt: row.email_confirmed_at } : null;
}

/** Local-provider/test path only — GoTrue creates these rows in production. */
export async function createAuthUser(
  db: PgDriver,
  id: string,
  email: string,
  encryptedPassword: string | null,
): Promise<void> {
  await db.exec('INSERT INTO auth.users (id, email, encrypted_password) VALUES ($1, $2, $3)', [
    id,
    email,
    encryptedPassword,
  ]);
}

/** Local-provider/test path only — GoTrue owns passwords in production. */
export async function setAuthUserPassword(
  db: PgDriver,
  id: string,
  encryptedPassword: string,
): Promise<void> {
  await db.exec('UPDATE auth.users SET encrypted_password = $1 WHERE id = $2', [
    encryptedPassword,
    id,
  ]);
}

/** The account's role in a workspace, or null when not an auth-bound member. */
export async function getMembershipRole(
  db: MemberStore,
  workspaceId: string,
  userId: string,
): Promise<MemberRole | null> {
  const rows = await db.query<{ role: string }>(
    'SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND removed_at IS NULL',
    [workspaceId, userId],
  );
  const role = rows[0]?.role;
  return isRole(role) ? role : null;
}

/**
 * The nine grantable rights (TEAM-INVITES §3.2, owner decision Q25). Viewing is
 * never a right — every seat can view — so each key here unlocks a group of
 * writes that used to require `owner`.
 */
export const RIGHTS = [
  'tasks',
  'experiments',
  'ai_spend',
  'repo_write',
  'connections',
  'destinations',
  'api_access',
  'team',
  'billing',
] as const;

export type Right = (typeof RIGHTS)[number];

/** What the invite form pre-ticks for each invitable role. */
export const PRESETS: Record<'admin' | 'member', readonly Right[]> = {
  // Billing starts off: card and plan changes are the rights most worth a
  // deliberate tick (owner decision Q26/Q27).
  admin: RIGHTS.filter((right) => right !== 'billing'),
  member: [],
};

export interface Membership {
  role: MemberRole;
  rights: Right[];
}

/** The seat this account holds in a workspace, or null when it holds none. */
export async function getMembership(
  db: MemberStore,
  workspaceId: string,
  userId: string,
): Promise<Membership | null> {
  const rows = await db.query<{ role: string; rights: string[] | null }>(
    'SELECT role, rights FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND removed_at IS NULL',
    [workspaceId, userId],
  );
  const row = rows[0];
  if (!row || !isRole(row.role)) return null;
  const rights = (row.rights ?? []).filter((r): r is Right => (RIGHTS as readonly string[]).includes(r));
  return { role: row.role, rights };
}

/** May this seat use this right? The Owner may use every one. */
export function can(membership: Membership | null, right: Right): boolean {
  if (!membership) return false;
  return membership.role === 'owner' || membership.rights.includes(right);
}

/**
 * The right a WRITE credential scope is exercised under (TEAM-INVITES Q29). A
 * token can never do more than the seat that minted it can do right now, so
 * each write scope is tied to the right its routes require:
 *   memory:write, operator:run    -> ai_spend (Ask memory, operator runs)
 *   crawl:run                      -> ai_spend (a crawl spends the crawler, as a run spends the model)
 *   changes:write, proposals:write -> tasks   (the board, approving a fix)
 *   issues:write                   -> tasks   (the Errors room: "a fix shipped", as its button is)
 *   seo:write                      -> experiments (the SEO room's free setup actions, as their buttons are)
 *   pages:write                    -> tasks   (the Page types room: what a page is, as its edits are; PT19, R13)
 *   board:write                    -> tasks   (What to do: an owner's mark on a to-do, as its buttons are; CVL-388 S9)
 * Anything else that writes falls to 'owner' — refused unless the Owner made it.
 */
export function rightForWriteScope(scope: string): Right | 'owner' {
  if (scope === 'memory:write' || scope === 'operator:run' || scope === 'crawl:run') return 'ai_spend';
  if (scope === 'changes:write' || scope === 'proposals:write' || scope === 'issues:write' || scope === 'pages:write' || scope === 'board:write') return 'tasks';
  // CVL-770 S24: a press token's funnel (0560's ask_press_seat_ok asks the same right of cvl_create_funnel).
  if (scope === 'seo:write' || scope === 'funnels:write') return 'experiments';
  return 'owner';
}

/**
 * What a route requires of the caller's seat (TEAM-INVITES §3.3):
 *   'member' — any seat; this is viewing, which is never a right
 *   'owner'  — the Owner only; the four Owner-only actions (Q26)
 *   a Right  — the Owner, or a seat with that right ticked
 */
export type Requirement = 'member' | 'owner' | Right;

/**
 * Why this seat may not do this, or null when it may. ONE place decides, so
 * connect-server, seo, the archived routes and MCP cannot disagree. The
 * sentences are stable: `'not a member of this workspace'` and
 * `'workspace owner role required'` predate rights and suites assert them.
 */
export function refusal(membership: Membership | null, required: Requirement): string | null {
  if (!membership) return 'not a member of this workspace';
  if (required === 'member') return null;
  if (required === 'owner') return membership.role === 'owner' ? null : 'workspace owner role required';
  return can(membership, required) ? null : `the ${required} right is required`;
}

/** Idempotent auth-bound membership insert (existing row's role is kept). */
export async function addMembership(
  db: PgDriver,
  workspaceId: string,
  userId: string,
  role: MemberRole,
): Promise<void> {
  await db.exec(
    `INSERT INTO workspace_members (workspace_id, user_id, role, created_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (workspace_id, user_id) WHERE user_id IS NOT NULL DO NOTHING`,
    [workspaceId, userId, role, new Date().toISOString()],
  );
}

/**
 * Run the idempotent owner seeding (SQL function from migration 0022, narrowed
 * by 0128): binds the auth account with this email as `owner` of the workspaces
 * that have NO auth-bound owner at all. A workspace that already has an owner —
 * its own, or anyone else's — is not touched.
 *
 * IT IS NOT A BLANKET GRANT, and it was until 0128. The un-narrowed version
 * bound this address to EVERY row in `workspaces`, which is a standing owner
 * role over every customer tenancy the moment self-serve signup opens. 0128's
 * header has the whole reasoning; the rule itself is defined once, in 0126.
 *
 * Returns the number of membership rows changed (0 = nothing to do).
 */
export async function seedOwnerMemberships(db: PgDriver, email: string): Promise<number> {
  const rows = await db.query<{ n: number }>('SELECT seed_owner_memberships($1) AS n', [email]);
  return rows[0]?.n ?? 0;
}

export interface MemberWorkspaceListItem {
  workspace_id: string;
  name: string;
  funnel_id: string;
  role: MemberRole;
}

/** The account's workspaces (auth-bound memberships only), oldest first. */
export async function listWorkspacesForUser(
  db: MemberStore,
  userId: string,
): Promise<MemberWorkspaceListItem[]> {
  return db.query<MemberWorkspaceListItem>(
    `SELECT w.id AS workspace_id, w.name AS name,
            (SELECT f.id FROM funnels f WHERE f.workspace_id = w.id
               -- the workspace's stage model, never a saved step funnel (0115)
               AND f.kind = 'stage_model'
             ORDER BY f.created_at ASC, f.ctid ASC LIMIT 1) AS funnel_id,
            m.role AS role
     FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
     WHERE m.user_id = $1 AND m.removed_at IS NULL
     ORDER BY w.created_at ASC, w.ctid ASC`,
    [userId],
  );
}
