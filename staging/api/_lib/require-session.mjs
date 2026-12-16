import { readAccount } from './account.mjs';
import { renewSession } from './session-renew.mjs';
import { gatePool, hasMembership } from './gate.mjs';
import { readViewAs } from './view-as.mjs';
import { isReadMethod, viewAsCookie } from './view-as-token.mjs';

/**
 * The guard the wrapper functions (S8) consume: cookie -> verified account,
 * per-workspace access, and the CSRF check for state-changing routes.
 */

/**
 * The authenticated session for a request, or null. Reads the __Host-cvl_account
 * cookie and verifies the JWT (JWKS + HS256, fail closed — see account.mjs).
 * Returns { userId, email, name, provider } or null. Given the response, a session about to expire is renewed first
 * (CVL-618, session-renew.mjs); a view-as read never is.
 */
export async function requireSession(req, res) {
  // Admin A7: while a view-as cookie is present it IS the identity (the admin,
  // reading one workspace) — or nobody, if it does not hold. Only on a read:
  // a view-as write is refused before this by refuseWhileViewAs.
  if (viewAsCookie(req)) {
    if (!isReadMethod(req.method)) return null;
    const grant = await readViewAs(req);
    return grant ? { userId: grant.actorId, email: grant.actorEmail, name: null, provider: 'view-as', viewAs: grant } : null;
  }
  if (res) await renewSession(req, res);
  return readAccount(req);
}

/**
 * Per-workspace access: a live workspace_members row for the requested
 * workspace, for everyone. The OWNER_EMAIL read-all branch (2026-08-23) was
 * removed by the admin module (decisions doc §2, Q-A): reading a customer's
 * workspace is admin view-as only, audited. Checked first on production
 * [removed when published: a note that named a real site or a private business detail]
 */
export async function workspaceAllowed({ userId }, workspaceId) {
  return hasMembership(userId, workspaceId);
}

/**
 * The suspension of a site's billing account: null, 'soft' or 'lock' (0259).
 * Throws when the database cannot answer: the door turns that into a 503.
 */
export async function accountSuspension(workspaceId) {
  const pool = gatePool();
  if (!pool) throw new Error('CONVERTLYFT_DB_PASSWORD unset');
  const { rows } = await pool.query('SELECT cvl_account_suspension($1) AS kind', [workspaceId]);
  return rows?.[0]?.kind ?? null;
}

/**
 * THE PER-WORKSPACE DOOR of the stats, SEO and connect wrappers (admin A7
 * replaced their bare `workspaceAllowed`). Null = go, else { status, error }:
 *   - view-as: reads of the granted workspace only (§4);
 *   - a member's seat (`workspaceAllowed`), then the account's suspension
 *     (R16): 'lock' refuses everything, 'soft' refuses everything but reads.
 */
export async function workspaceDoor(req, identity, workspaceId) {
  const read = isReadMethod(req.method);
  if (identity.viewAs) {
    if (!read) return { status: 403, error: 'view_as_read_only' };
    return identity.viewAs.workspaceId === workspaceId ? null : { status: 403, error: 'forbidden' };
  }
  if (!(await workspaceAllowed(identity, workspaceId))) return { status: 403, error: 'forbidden' };
  let kind;
  try {
    kind = await accountSuspension(workspaceId);
  } catch (error) {
    console.error('suspension check failed (fail closed):', error?.message ?? error);
    return { status: 503, error: 'unavailable' };
  }
  if (kind === 'lock') return { status: 403, error: 'account_locked' };
  if (kind === 'soft' && !read) return { status: 403, error: 'account_suspended' };
  return null;
}

/**
 * CSRF guard for state-changing cookie-authenticated routes — port of
 * `.archive/web/lib/same-origin.ts`:
 *   - Origin present -> its host must match the request Host
 *   - Sec-Fetch-Site present -> must be "same-origin"
 *   - both absent (curl, tests) -> allow
 * Returns null when the request may proceed, else { status: 403, error }.
 */
export function assertSameOrigin(req) {
  const origin = req.headers?.origin;
  if (origin !== undefined && origin !== null) {
    let originHost;
    try {
      originHost = new URL(origin).host;
    } catch {
      return { status: 403, error: 'bad Origin header' };
    }
    if (originHost !== req.headers?.host) {
      return { status: 403, error: 'cross-origin state change rejected' };
    }
  }
  const fetchSite = req.headers?.['sec-fetch-site'];
  if (fetchSite !== undefined && fetchSite !== null && fetchSite !== 'same-origin') {
    return { status: 403, error: 'cross-site state change rejected' };
  }
  return null;
}
