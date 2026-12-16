import { clearLegacyAccountCookieHeader, clearSessionCookieHeaders, readAccountToken } from '../_lib/account.mjs';
import { renewSession } from '../_lib/session-renew.mjs';
import { oauthEnv, oauthFetch } from '../_lib/oauth.mjs';
import { assertSameOrigin } from '../_lib/require-session.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * POST /api/auth/logout — clear the account cookie; best-effort revoke at
 * GoTrue (the cookie clearing is the logout — an unreachable GoTrue must not
 * keep a person signed in). 204 either way.
 * CVL-618: both cookies go, and an expired access token is renewed first so GoTrue's /logout is accepted and the
 * refresh token dies with the session instead of outliving the cookie.
 */
export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('allow', 'POST');
    return json(res, 405, { error: 'method not allowed' });
  }
  const csrf = assertSameOrigin(req);
  if (csrf) return json(res, csrf.status, { error: csrf.error });

  await renewSession(req, res);
  const token = readAccountToken(req);
  const env = oauthEnv();
  if (token && env) {
    try {
      await oauthFetch()(`${env.supabaseUrl}/auth/v1/logout`, {
        method: 'POST',
        headers: { apikey: env.anonKey, authorization: `Bearer ${token}` },
      });
    } catch {
      // Best-effort only.
    }
  }
  res.statusCode = 204;
  res.setHeader('set-cookie', [...clearSessionCookieHeaders(), clearLegacyAccountCookieHeader()]);
  res.end();
}
