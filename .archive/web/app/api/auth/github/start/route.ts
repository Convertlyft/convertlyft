import { oauthStartHandler } from '../../../../../lib/oauth-route-handlers';

/** POST /api/auth/github/start (CVL-130) — see lib/oauth-route-handlers. */
export const POST = oauthStartHandler('github');
