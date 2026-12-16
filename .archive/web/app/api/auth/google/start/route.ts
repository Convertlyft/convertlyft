import { oauthStartHandler } from '../../../../../lib/oauth-route-handlers';

/** POST /api/auth/google/start (CVL-129) — see lib/oauth-route-handlers. */
export const POST = oauthStartHandler('google');
