import { oauthCallbackHandler } from '../../../../../lib/oauth-route-handlers';

/**
 * GET /api/auth/github/callback (CVL-130) — see lib/oauth-route-handlers.
 *
 * CVL-257 — CALLED FROM OUTSIDE THIS REPOSITORY. This path is a redirect URI
 * registered with GitHub; the browser arrives here from github.com after the
 * owner consents. No file in this repository should name it, and its absence
 * from the caller graph is the design, not a gap.
 */
export const GET = oauthCallbackHandler('github');
