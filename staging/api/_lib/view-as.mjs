import { gatePool } from './gate.mjs';
import { VIEW_AS_COOKIE, isReadMethod, verifyViewAs, viewAsCookie, viewAsKey } from './view-as-token.mjs';

/**
 * View-as on the customer doors (admin module A7; decisions §4, Q9).
 *
 * `readViewAs` — the grant behind the `__Host-cvl_view_as` cookie, or null:
 * a token that verifies under VIEW_AS_SIGNING_KEY (view-as-token.mjs) AND an
 * open view_as_grants row with the same jti, admin and workspace that has been
 * entered, is not ended and has not expired. No row, no view (fail closed).
 *
 * `refuseWhileViewAs` — THE ONE SHARED GUARD the stats, SEO and connect
 * wrappers run first: while a view-as cookie is present at all (valid or not),
 * every request that is not a GET or HEAD is refused. A view is read-only by
 * construction, not by each route remembering.
 */

export { VIEW_AS_COOKIE };

export function refuseWhileViewAs(req) {
  if (!viewAsCookie(req)) return null;
  if (isReadMethod(req.method)) return null;
  return { status: 403, error: 'view_as_read_only' };
}

export async function readViewAs(req) {
  const token = viewAsCookie(req);
  if (!token) return null;
  const claims = verifyViewAs(token, viewAsKey());
  if (!claims) return null;
  const pool = gatePool();
  if (!pool) return null;
  try {
    const { rows } = await pool.query(
      `select jti, actor_id, actor_email, workspace_id, expires_at from view_as_grants
        where jti = $1 and actor_id = $2 and workspace_id = $3
          and entered_at is not null and ended_at is null and expires_at > now()`,
      [claims.jti, claims.actorId, claims.workspaceId],
    );
    const g = rows?.[0];
    if (!g) return null;
    return {
      jti: g.jti,
      actorId: g.actor_id,
      actorEmail: g.actor_email ?? null,
      workspaceId: g.workspace_id,
      expiresAt: new Date(g.expires_at).toISOString(),
    };
  } catch (error) {
    console.error('view-as grant check failed (fail closed):', error?.message ?? error);
    return null;
  }
}

/** Clear the view-as cookie (Exit, or an ended grant). */
export function clearViewAsCookie() {
  return `${VIEW_AS_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`;
}

/** The view-as cookie: host-only (`__Host-`), HttpOnly, at most the grant's life. */
export function viewAsCookieHeader(token, maxAgeSeconds) {
  return `${VIEW_AS_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
}
