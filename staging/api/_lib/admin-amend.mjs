import { audit } from './admin-store.mjs';

/**
 * Admin module A7 — AMEND MODE's allowlist (decisions §4, Q9).
 *
 * The admin never acts as the customer. Each operation below is a named,
 * admin-owned change (actor = the admin, on_behalf_of = the workspace) with a
 * before/after admin_audit row and an 'amend' account notice the customer sees.
 * Nothing here spends credits or touches billing, and nothing that is not in
 * this list can run: an unknown op is refused before the database is asked.
 */

const MAX_NAME = 100;

function httpUrl(raw) {
  try {
    const u = new URL(String(raw ?? '').trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
  } catch {
    return null;
  }
}

/** op -> { column, read(input) -> value | undefined (invalid), label } */
export const AMEND_OPS = {
  'workspace.rename': {
    column: 'name',
    label: 'the site name',
    read: (i) => {
      const v = typeof i?.name === 'string' ? i.name.trim() : '';
      return v.length >= 1 && v.length <= MAX_NAME ? v : undefined;
    },
  },
  'workspace.site_url': {
    column: 'site_url',
    label: 'the site address',
    read: (i) => httpUrl(i?.site_url) ?? undefined,
  },
  'workspace.heatmap': {
    column: 'heatmap_enabled',
    label: 'heatmap collection',
    read: (i) => (typeof i?.enabled === 'boolean' ? i.enabled : undefined),
  },
};

/**
 * Run one allowlisted op inside an open amend window. `q` is a client in the
 * caller's transaction. Returns { ok, before, after } or { ok: false, status, error }.
 */
export async function runAmend(q, { grantId, op, input }, ctx, meta = {}) {
  if (ctx.session.role !== 'super_admin') return { ok: false, status: 403, error: 'super_admin_required' };
  const spec = Object.hasOwn(AMEND_OPS, op) ? AMEND_OPS[op] : null;
  if (!spec) return { ok: false, status: 400, error: 'op_not_allowed' };
  const value = spec.read(input);
  if (value === undefined) return { ok: false, status: 400, error: 'bad_input' };
  const grant = (await q.query(
    `select id, workspace_id from amend_grants
      where id = $1 and actor_id = $2 and ended_at is null and expires_at > now()`,
    [grantId, ctx.session.actorId])).rows[0];
  if (!grant) return { ok: false, status: 403, error: 'amend_window_closed' };
  const ws = grant.workspace_id;
  // spec.column is one of three literals above, never input.
  const before = (await q.query(`select ${spec.column} as v from workspaces where id = $1 for update`, [ws])).rows[0];
  if (!before) return { ok: false, status: 404, error: 'unknown_workspace' };
  await q.query(`update workspaces set ${spec.column} = $2 where id = $1`, [ws, value]);
  await q.query(
    `insert into account_notices (workspace_id, kind, message, created_by) values ($1, 'amend', $2, $3)`,
    [ws, `Convertlyft support changed ${spec.label} for this site.`, ctx.session.actorId]);
  await audit({
    actorId: ctx.session.actorId, actorEmail: ctx.session.email, action: `admin.amend.${op}`, targetType: 'workspace',
    targetId: ws, onBehalfOf: ws, before: { [spec.column]: before.v }, after: { [spec.column]: value },
    relatedId: grant.id, ip: ctx.ip, userAgent: meta.userAgent ?? null,
  }, q);
  return { ok: true, before: before.v, after: value };
}
