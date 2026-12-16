import { gatePool } from '../_lib/gate.mjs';
import { assertSameOrigin } from '../_lib/require-session.mjs';
import { json } from '../_lib/respond.mjs';
import { clearViewAsCookie } from '../_lib/view-as.mjs';
import { verifyViewAs, viewAsCookie, viewAsKey } from '../_lib/view-as-token.mjs';

/**
 * POST /api/view-as/exit — "Exit" on the red view-as banner (admin A7, §4).
 * Ends the grant row (so the token is dead everywhere at once, not only in
 * this browser) and clears the cookie. Same-origin only. It is the one POST a
 * view-as browser may make, and it is not behind the three data wrappers.
 */
export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('allow', 'POST');
    return json(res, 405, { error: 'method not allowed' });
  }
  const denied = assertSameOrigin(req);
  if (denied) return json(res, denied.status, { error: denied.error });
  const claims = verifyViewAs(viewAsCookie(req) ?? '', viewAsKey());
  const pool = gatePool();
  if (claims && pool) {
    try {
      await pool.query('update view_as_grants set ended_at = now() where jti = $1 and ended_at is null', [claims.jti]);
    } catch (error) {
      console.error('view-as exit could not end the grant:', error?.message ?? error);
    }
  }
  return json(res, 200, { ok: true }, { 'set-cookie': clearViewAsCookie() });
}
