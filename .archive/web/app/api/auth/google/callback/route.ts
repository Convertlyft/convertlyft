import { oauthCallbackHandler } from '../../../../../lib/oauth-route-handlers';

/**
 * GET /api/auth/google/callback (CVL-129) — see lib/oauth-route-handlers.
 *
 * CVL-257 — CALLED FROM OUTSIDE THIS REPOSITORY. This path is a redirect URI
 * registered with Google; the browser arrives here from accounts.google.com
 * after the owner consents. No file in this repository should name it.
 */
export const GET = oauthCallbackHandler('google');
