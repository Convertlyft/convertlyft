import {
  appUrl,
  inviteCookieHeader,
  isInviteToken,
  isPromoCode,
  isScanId,
  mintCodeVerifier,
  oauthAuthorizeUrl,
  oauthEnv,
  promoCookieHeader,
  providerFromRequest,
  queryParam,
  scanCookieHeader,
  stateCookieHeader,
} from '../../_lib/oauth.mjs';
import { clientIp, rateLimit, SIGN_IN_RATE_PER_MIN } from '../../_lib/rate-limit.mjs';
import { json, redirect } from '../../_lib/respond.mjs';

/**
 * GET|POST /api/auth/{google|github}/start — mint the PKCE verifier, park it
 * in the HttpOnly `__Host-` state cookie, and send the browser to GoTrue's
 * consent screen (302), or hand the URL back as JSON when the caller asks
 * (`Accept: application/json`) so it can navigate itself after the
 * Set-Cookie lands. No invite material on staging, so a plain GET is safe —
 * nothing secret ever enters a URL.
 */
export default function handler(req, res) {
  const provider = providerFromRequest(req);
  if (!provider) return json(res, 404, { error: 'unknown provider' });
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('allow', 'GET, POST');
    return json(res, 405, { error: 'method not allowed' });
  }

  // DDoS audit 2026-10: this door had no throttle. Per sender, before any work.
  const rl = rateLimit(`oauth-start|${clientIp(req)}`, SIGN_IN_RATE_PER_MIN);
  if (!rl.ok) {
    return json(res, 429, { error: 'too many sign-in attempts — try again shortly' }, {
      'retry-after': String(rl.retryAfter),
      'cache-control': 'no-store',
    });
  }

  const env = oauthEnv();
  if (!env) return json(res, 503, { error: `${provider} sign-in is not configured` });

  // The return host is configuration (CONVERTLYFT_APP_URL), never the
  // request's word — GoTrue must return the browser HERE.
  //
  // AND IT MUST BE SET. Staging deploys as a protected PREVIEW, so the host
  // this request arrived on is a per-run hostname that nothing can have
  // pre-registered: not Supabase Auth's redirect allow-list, and not the
  // `__Host-` verifier cookie, which is bound to the host that set it. An
  // empty app URL would mint a RELATIVE `redirect_to` — silently resolving
  // against that per-run host and stranding the owner on `bad_state` — so an
  // absent one is our outage, said with the same typed refusal the sign-in
  // card already renders.
  const app = appUrl();
  if (!app) return json(res, 503, { error: `${provider} sign-in is not configured` });

  const verifier = mintCodeVerifier();
  const url = oauthAuthorizeUrl(env, provider, verifier, `${app}/api/auth/${provider}/callback`);
  // TEAM-INVITES S4: an accept page sends `?invite=`. The token rides its own
  // HttpOnly cookie to the callback, which claims it before the gate. A value
  // that is not token-shaped is ignored rather than refused — sign-in still works.
  const invite = queryParam(req, 'invite');
  const cookies = [stateCookieHeader(verifier)];
  if (isInviteToken(invite)) cookies.push(inviteCookieHeader(invite));
  // S34: /start sends `?scan=` when the visitor arrived from a free scan. The
  // run id rides its own HttpOnly cookie to the callback, which stores it on the
  // signup and claims it. Anything not run-id-shaped is ignored, like `?invite=`.
  const scan = queryParam(req, 'scan');
  if (isScanId(scan)) cookies.push(scanCookieHeader(scan));
  // Admin A3: a `?promo=` link's code rides its own cookie to the callback,
  // which redeems it once the account exists. A malformed one is ignored.
  const promo = queryParam(req, 'promo');
  if (isPromoCode(promo)) cookies.push(promoCookieHeader(promo));
  const headers = {
    'set-cookie': cookies.length === 1 ? cookies[0] : cookies,
    'cache-control': 'no-store',
  };
  if ((req.headers?.accept ?? '').includes('application/json')) {
    return json(res, 200, { url }, headers);
  }
  return redirect(res, url, headers);
}
