import { randomBytes, randomUUID } from 'node:crypto';
import { audit, sha256 } from './admin-store.mjs';
import { VIEW_AS_MINUTES, viewAsKey } from './view-as-token.mjs';

/**
 * Admin module A7 — opening and closing view-as and amend windows (decisions
 * §4, Q9). The grant row IS the audit; an admin_audit row is written beside it
 * so the Audit log tab shows every window in one list.
 *
 * VIEW-AS hands the admin page a one-time entry link on the customer host:
 * https://convertlyft.example/api/view-as/enter?code=… — the code is random, stored
 * hashed, good once, and only until the grant expires. The signed token is
 * minted there (the `__Host-` cookie can only be set by the host it is for).
 *
 * AMEND is super_admin only and is opened through the step-up nonce
 * (admin-guard takePendingAction): 15 minutes, then the allowlisted endpoints
 * of admin-amend.mjs refuse.
 */

export const CUSTOMER_ORIGIN = 'https://convertlyft.example';
/** Decisions §4: amend mode lasts 15 minutes. */
export const AMEND_MINUTES = 15;

/** Open a view-as grant. Returns { ok, jti, enterUrl, expiresAt } or { ok: false, error }. */
export async function openViewAs(q, { workspaceId, reason }, ctx, meta = {}) {
  if (!viewAsKey()) return { ok: false, error: 'view_as_not_configured' };
  const ws = (await q.query('select id from workspaces where id = $1', [workspaceId])).rows[0];
  if (!ws) return { ok: false, error: 'unknown_workspace' };
  const jti = randomUUID();
  const code = randomBytes(32).toString('base64url');
  const { rows } = await q.query(
    `insert into view_as_grants (jti, actor_id, actor_email, workspace_id, reason, entry_code_hash, expires_at, ip)
     values ($1, $2, $3, $4, $5, $6, now() + make_interval(mins => $7), $8) returning expires_at`,
    [jti, ctx.session.actorId, ctx.session.email ?? null, workspaceId, reason, sha256(code), VIEW_AS_MINUTES, ctx.ip ?? null]);
  await audit({
    actorId: ctx.session.actorId, actorEmail: ctx.session.email, action: 'admin.view_as.open', targetType: 'workspace',
    targetId: workspaceId, onBehalfOf: workspaceId, after: { jti, minutes: VIEW_AS_MINUTES }, reason,
    relatedId: jti, ip: ctx.ip, userAgent: meta.userAgent ?? null,
  }, q);
  return {
    ok: true, jti, expiresAt: new Date(rows[0].expires_at).toISOString(),
    enterUrl: `${CUSTOMER_ORIGIN}/api/view-as/enter?code=${encodeURIComponent(code)}`,
  };
}

/** End a view-as grant early (the admin's own, or any for super_admin). */
export async function endViewAs(q, { jti }, ctx, meta = {}) {
  const { rows } = await q.query(
    `update view_as_grants set ended_at = now()
      where jti = $1 and ended_at is null and (actor_id = $2 or $3) returning workspace_id`,
    [jti, ctx.session.actorId, ctx.session.role === 'super_admin']);
  if (!rows[0]) return { ok: false, error: 'unknown_or_ended' };
  await audit({
    actorId: ctx.session.actorId, actorEmail: ctx.session.email, action: 'admin.view_as.end', targetType: 'workspace',
    targetId: rows[0].workspace_id, onBehalfOf: rows[0].workspace_id, relatedId: jti, ip: ctx.ip, userAgent: meta.userAgent ?? null,
  }, q);
  return { ok: true };
}

/** Open an amend window (after step-up; super_admin checked by the caller). */
export async function openAmend(q, { workspaceId, reason }, ctx, meta = {}) {
  const ws = (await q.query('select id from workspaces where id = $1', [workspaceId])).rows[0];
  if (!ws) return { ok: false, error: 'unknown_workspace' };
  const { rows } = await q.query(
    `insert into amend_grants (actor_id, workspace_id, reason, expires_at)
     values ($1, $2, $3, now() + make_interval(mins => $4)) returning id, expires_at`,
    [ctx.session.actorId, workspaceId, reason, AMEND_MINUTES]);
  await audit({
    actorId: ctx.session.actorId, actorEmail: ctx.session.email, action: 'admin.amend.open', targetType: 'workspace',
    targetId: workspaceId, onBehalfOf: workspaceId, after: { grant: rows[0].id, minutes: AMEND_MINUTES }, reason,
    relatedId: rows[0].id, ip: ctx.ip, userAgent: meta.userAgent ?? null,
  }, q);
  return { ok: true, id: rows[0].id, expiresAt: new Date(rows[0].expires_at).toISOString() };
}

export async function endAmend(q, { id }, ctx, meta = {}) {
  const { rows } = await q.query(
    `update amend_grants set ended_at = now() where id = $1 and actor_id = $2 and ended_at is null returning workspace_id`,
    [id, ctx.session.actorId]);
  if (!rows[0]) return { ok: false, error: 'unknown_or_ended' };
  await audit({
    actorId: ctx.session.actorId, actorEmail: ctx.session.email, action: 'admin.amend.end', targetType: 'workspace',
    targetId: rows[0].workspace_id, onBehalfOf: rows[0].workspace_id, relatedId: id, ip: ctx.ip, userAgent: meta.userAgent ?? null,
  }, q);
  return { ok: true };
}
