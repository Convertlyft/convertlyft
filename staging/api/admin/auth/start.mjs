import { mintCodeVerifier, oauthAuthorizeUrl, oauthEnv } from '../../_lib/oauth.mjs';
import { ADMIN_ORIGIN, OAUTH_COOKIE, SIGN_IN_LIMIT_PER_MINUTE, admitRequest } from '../../_lib/admin-guard.mjs';
import { json, redirect } from '../../_lib/respond.mjs';

/**
 * GET /api/admin/auth/start — admin sign-in, GOOGLE ONLY (decisions doc §2, R2).
 *
 * GitHub is linked to the owner's same GoTrue user id, and the JWT's
 * app_metadata.provider names the account's FIRST provider, not this sign-in's,
 * and amr says only "oauth" for both. So the only trustworthy record of which
 * provider was used is the one this route writes: the verifier cookie carries
 * `google.` before the verifier, and the callback accepts nothing else. This
 * route never builds a GitHub URL.
 *
 * Separate from /api/auth/{provider}/start on purpose: no invite, no scan, no
 * provisioning, and GoTrue returns the browser to the admin host's own callback.
 */
export const ADMIN_CALLBACK = `${ADMIN_ORIGIN}/api/admin/auth/callback`;

export default async function handler(req, res) {
  if (!(await admitRequest(req, res, { bucket: 'signin', limit: SIGN_IN_LIMIT_PER_MINUTE }))) return undefined;
  if (req.method !== 'GET') {
    res.setHeader('allow', 'GET');
    return json(res, 405, { error: 'method_not_allowed' });
  }
  const env = oauthEnv();
  if (!env) return json(res, 503, { error: 'not_configured' });
  const verifier = mintCodeVerifier();
  const url = oauthAuthorizeUrl(env, 'google', verifier, ADMIN_CALLBACK);
  return redirect(res, url, {
    'set-cookie': `${OAUTH_COOKIE}=google.${verifier}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`,
    'cache-control': 'no-store',
  });
}
