import { readAccount } from '../_lib/account.mjs';
import { requireSession } from '../_lib/require-session.mjs';
import { renewSession } from '../_lib/session-renew.mjs';
import { viewAsCookie } from '../_lib/view-as-token.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * GET /api/auth/session — who the __Host-cvl_account cookie says this is.
 * 200 { user_id, email, name?, provider } | 200 { signed_in: false }. Cookie-based, never cached.
 * CVL-462 row 27 (REA F10): nobody signed in was a 401, which every anonymous /app logged as a console error; it is
 * the answer, not a failure. The app reads any 200 without `provider` as signed out (internals/auth.js).
 * user_id is the caller's own id: the app hands it to its Convertlyft tag.
 */
export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (req.method !== 'GET') {
    res.setHeader('allow', 'GET');
    return json(res, 405, { error: 'method not allowed' });
  }
  // Admin A7: during view-as the admin is signed in AS ITSELF with a read grant.
  if (viewAsCookie(req)) {
    const viewer = await requireSession(req);
    if (!viewer) return json(res, 401, { error: 'unauthenticated' });
    return json(res, 200, {
      user_id: viewer.userId, email: viewer.email, provider: 'view-as',
      view_as: { workspace_id: viewer.viewAs.workspaceId, expires_at: viewer.viewAs.expiresAt },
    });
  }
  // CVL-618: the app asks here first on every load, so this is where an idle hour is renewed.
  await renewSession(req, res);
  const account = await readAccount(req);
  if (!account) return json(res, 200, { signed_in: false });
  const body = { user_id: account.userId, email: account.email, provider: account.provider };
  if (account.name) body.name = account.name;
  return json(res, 200, body);
}
