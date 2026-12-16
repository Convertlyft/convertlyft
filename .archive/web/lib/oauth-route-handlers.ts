import { getDb } from '@convertlyft/db';
import { clearLegacyAccountCookieHeader, sessionCookieHeaders } from './account';
import { appOrigin } from './auth-provider';
import {
  clearStateCookieHeader,
  exchangePkceCode,
  gateOAuthAccount,
  googleAuthEnv,
  mintCodeVerifier,
  oauthAuthorizeUrl,
  readOAuthState,
  stateCookieHeader,
  type OAuthProvider,
} from './google-auth';
import { clientIp, rateLimit } from './rate-limit';
import { assertSameOrigin } from './same-origin';

/**
 * The OAuth route pair, one per provider (CVL-129 google, CVL-130 github).
 * One implementation on purpose: the two flows must never drift apart on a
 * security property — the state cookie, the gate, the no-store answer. The
 * route files under app/api/auth/<provider>/ are one-line bindings.
 */

/** Same ceiling as login's per-IP one: each hit costs an upstream exchange. */
const MAX_CALLBACKS_PER_IP = 30;

/**
 * POST /api/auth/<provider>/start — mint the PKCE verifier, park it (with any
 * invite material the person entered) in the HttpOnly state cookie, and hand
 * back the GoTrue authorize URL for the browser to navigate to.
 * Body: { invite_code?, invite_token? }.
 *
 * A POST that returns the URL, not a GET that redirects: invite material
 * travels in the body (H2 — never in a URL the browser keeps), and the fetch
 * response's Set-Cookie lands before the client navigates. No rate limit —
 * this route calls nothing upstream; the exchange in the callback does.
 */
export function oauthStartHandler(provider: OAuthProvider): (req: Request) => Promise<Response> {
  return async function POST(req: Request): Promise<Response> {
    // Starting a flow sets the state cookie a later callback trusts, so a
    // cross-site start is a login-CSRF foothold (CVL-25 / M5's rule).
    const csrf = assertSameOrigin(req);
    if (csrf) return csrf;

    const env = googleAuthEnv();
    if (!env) {
      return Response.json({ error: `${provider} sign-in is not configured` }, { status: 503 });
    }

    let body: { invite_code?: unknown; invite_token?: unknown } = {};
    try {
      body = (await req.json()) as typeof body;
    } catch {
      // An empty body is a plain "continue with <provider>" — nothing to carry.
    }
    const inviteCode = typeof body.invite_code === 'string' ? body.invite_code.trim() : '';
    const inviteToken = typeof body.invite_token === 'string' ? body.invite_token.trim() : '';

    const verifier = mintCodeVerifier();
    // The reset flow's rule (lib/auth-provider appOrigin): the return host is
    // configuration, never the request's word — a proxy or preview host would
    // mint a redirect_to GoTrue's allowlist has never heard of, and the flow
    // would strand after consent. GoTrue must return the browser HERE.
    const url = oauthAuthorizeUrl(
      env,
      provider,
      verifier,
      `${appOrigin()}/api/auth/${provider}/callback`,
    );
    return Response.json(
      { url },
      {
        headers: {
          'set-cookie': stateCookieHeader({
            verifier,
            inviteCode: inviteCode || null,
            inviteToken: inviteToken || null,
          }),
        },
      },
    );
  };
}

/**
 * GET /api/auth/<provider>/callback — where GoTrue sends the browser back
 * with `?code=`. Exchange the code server-side against the verifier cookie,
 * hold the invite gate, and only then mint the account cookie. Every failure
 * is a redirect to /signin with a one-word reason the page turns into house
 * voice — a person is standing on this URL, not an API caller.
 *
 * This is a GET that sets a cookie, which is exactly the login-CSRF shape —
 * the PKCE verifier cookie is the defence (see lib/google-auth). The state
 * cookie is spent on every outcome: one consent, one chance to use it.
 */
export function oauthCallbackHandler(provider: OAuthProvider): (req: Request) => Promise<Response> {
  return async function GET(req: Request): Promise<Response> {
    const requestUrl = new URL(req.url);

    // no-store on every answer: this is the one GET in the app whose response
    // can carry the account cookie, and a misbehaving intermediary caching it
    // would hand one person's session to the next.
    function bounce(reason: 'failed' | 'uninvited'): Response {
      const to = new URL(`/signin?${provider}=${reason}`, requestUrl.origin);
      return new Response(null, {
        status: 302,
        headers: {
          location: to.toString(),
          'set-cookie': clearStateCookieHeader(),
          'cache-control': 'no-store',
        },
      });
    }

    const env = googleAuthEnv();
    if (!env) return bounce('failed');

    const limit = rateLimit(`${provider}-callback:ip:${clientIp(req)}`, MAX_CALLBACKS_PER_IP);
    if (!limit.ok) return bounce('failed');

    const code = requestUrl.searchParams.get('code');
    const state = readOAuthState(req);
    if (requestUrl.searchParams.get('error') !== null || !code || !state) {
      return bounce('failed');
    }

    const exchange = await exchangePkceCode(env, code, state.verifier);
    if (!exchange.ok) {
      console.error(`${provider} sign-in exchange failed:`, exchange.error);
      return bounce('failed');
    }

    const gate = await gateOAuthAccount((await getDb()).rawDriver(), {
      userId: exchange.userId,
      email: exchange.email,
      providers: exchange.providers,
      // Open signup's door turns on this and nothing else — see
      // `gateOAuthAccount`'s door 6.
      emailVerified: exchange.emailVerified,
      inviteCode: state.inviteCode,
      inviteToken: state.inviteToken,
    });
    if (!gate.allowed) return bounce(gate.retry ? 'failed' : 'uninvited');

    const headers = new Headers({
      location: new URL(gate.next, requestUrl.origin).toString(),
      'cache-control': 'no-store',
    });
    // CVL-618: both cookies, 30 days each (the live copy is staging/api/auth/[provider]/callback.mjs).
    for (const cookie of sessionCookieHeaders(exchange.accessToken, exchange.refreshToken)) headers.append('set-cookie', cookie);
    headers.append('set-cookie', clearLegacyAccountCookieHeader());
    headers.append('set-cookie', clearStateCookieHeader());
    return new Response(null, { status: 302, headers });
  };
}
