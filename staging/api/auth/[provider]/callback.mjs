import { clearLegacyAccountCookieHeader, readCookie, sessionCookieHeaders } from '../../_lib/account.mjs';
import {
  adsSignupCookieHeader,
  claimInviteAtSignIn,
  gateSignIn,
  hasMembership,
  isOwnerEmail,
  provisionAtSignIn,
  recordSigninReturn,
  redeemPromoAtSignIn,
  stitchAtSignIn,
} from '../../_lib/gate.mjs';
import {
  appUrl,
  clearInviteCookieHeader,
  clearPromoCookieHeader,
  clearScanCookieHeader,
  clearStateCookieHeader,
  exchangePkceCode,
  oauthEnv,
  providerFromRequest,
  queryParam,
  readInviteToken,
  readPendingPromo,
  readPendingScan,
  readVerifier,
} from '../../_lib/oauth.mjs';
import { clientIp, rateLimit, SIGN_IN_RATE_PER_MIN } from '../../_lib/rate-limit.mjs';
import { json, redirect } from '../../_lib/respond.mjs';

/** The SEO room's crawl findings (apps/web internals/pending-scan.js SCAN_LANDING). */
const SCAN_FINDINGS = '#/seo?area=site&view=findings';

/**
 * GET /api/auth/{google|github}/callback — where GoTrue sends the browser
 * back with `?code=`. Exchange the code server-side against the verifier
 * cookie, hold the gate, and only then mint the account cookie. Every failure
 * is a redirect with a one-word reason — a person is standing on this URL,
 * not an API caller, and provider error detail stays in the server log.
 *
 * This is a GET that sets a cookie, which is exactly the login-CSRF shape —
 * the PKCE verifier cookie is the defence. The state cookie is spent on
 * every outcome: one consent, one chance to use it.
 */
export default async function handler(req, res) {
  const provider = providerFromRequest(req);
  if (!provider) return json(res, 404, { error: 'unknown provider' });
  if (req.method !== 'GET') {
    res.setHeader('allow', 'GET');
    return json(res, 405, { error: 'method not allowed' });
  }

  const app = appUrl();
  const verifier = readVerifier(req);
  // A sign-in on its way back to an AI app's consent screen (MCP) did not start at one of our doors: no return event.
  const appConsent = oauthReturnPath(readCookie(req, 'cvl_oauth_next')) !== null;
  // CRO-1 (review #2, the return half): how this trip ended goes to the marketing funnel (gate.mjs
  // recordSigninReturn). Only with a verifier cookie (a trip begun at our start route; the event id is derived from it,
  // so a replay is one event) and within a per-sender limit. An error before the exchange cannot be authenticated (a
  // script can forge the cookie): the limits are what bound it, and it reaches only our own marketing counts. The
  // reason is always one of our own codes, never the provider's text.
  const returned = (outcome, reason, userId = null) => (verifier && !appConsent && rateLimit(`oauth-return|${clientIp(req)}`, SIGN_IN_RATE_PER_MIN).ok
    ? recordSigninReturn({ req, provider, outcome, reason, origin: app, trip: verifier, userId })
    : undefined);
  // no-store on every answer: this is the one GET whose response can carry
  // the account cookie, and a misbehaving intermediary caching it would hand
  // one person's session to the next.
  async function bounce(reason, seenEmail, returnReason = reason) {
    if (returnReason) await returned('error', returnReason);
    let target = `${app}/app/#/auth?error=${reason}`;
    if (seenEmail) target += `&seen=${encodeURIComponent(seenEmail)}`;
    return redirect(res, target, {
      'set-cookie': clearStateCookieHeader(),
      'cache-control': 'no-store',
    });
  }

  const env = oauthEnv();
  if (!env) return bounce('exchange_failed');

  const code = queryParam(req, 'code');
  const providerError = queryParam(req, 'error');
  if (providerError !== null || !code || !verifier) {
    // A person who said no at the provider comes back with error=access_denied (OAuth 2.0, RFC 6749 §4.1.2.1).
    // No I/O ahead of the callback's own per-sender limit (security review): a return is posted only inside it, and
    // a request with no verifier never touches it, as before.
    const counted = verifier && rateLimit(`oauth-callback|${clientIp(req)}`, SIGN_IN_RATE_PER_MIN).ok;
    const why = providerError === 'access_denied' ? 'cancelled' : providerError !== null ? 'provider_error' : 'bad_state';
    return bounce('bad_state', undefined, counted ? why : null);
  }

  // DDoS audit 2026-10: a code plus ANY verifier cookie is one outbound GoTrue
  // call, and this door had no throttle. Per sender, before the exchange.
  // A sender held here is not a trip that ended: nothing goes to the funnel.
  if (!rateLimit(`oauth-callback|${clientIp(req)}`, SIGN_IN_RATE_PER_MIN).ok) return bounce('rate_limited', undefined, null);

  const exchange = await exchangePkceCode(env, code, verifier, clientIp(req));
  if (!exchange.ok) {
    console.error(`${provider} sign-in exchange failed:`, exchange.error);
    return bounce('exchange_failed');
  }

  // TEAM-INVITES S4: an invite parked by the start route is claimed BEFORE the
  // gate, because the claim writes the very seat the gate then finds. The
  // address is the one GoTrue verified, never anything the browser sent (Q13).
  const inviteToken = readInviteToken(req);
  let claimedSeat = false;
  if (inviteToken) {
    const claimed = await claimInviteAtSignIn({
      userId: exchange.userId,
      email: exchange.email,
      token: inviteToken,
      emailConfirmed: exchange.emailConfirmed,
    });
    claimedSeat = claimed.ok;
    if (!claimed.ok && (claimed.reason === 'wrong_email' || claimed.reason === 'expired')) {
      // Back to the accept page, which says what happened and what to do. No
      // account cookie: the invite was the reason for this sign-in.
      await returned('error', claimed.reason === 'wrong_email' ? 'invite_wrong_email' : 'invite_expired');
      let target = `${app}/app/#/invite/${encodeURIComponent(inviteToken)}?error=${claimed.reason}`;
      if (claimed.reason === 'wrong_email') target += `&for=${encodeURIComponent(claimed.invitedEmail)}`;
      return redirect(res, target, {
        'set-cookie': [clearStateCookieHeader(), clearInviteCookieHeader()],
        'cache-control': 'no-store',
      });
    }
  }

  // MVP-LAUNCH S4 — sign-UP. A new person whose address the provider confirmed
  // is given a workspace BEFORE the gate, which then passes on that membership;
  // the gate itself is unchanged. An unconfirmed address is never provisioned
  // and is refused below exactly as before. Skipped for the owner (admitted by
  // address, holds no seat by design) and for anyone who already has somewhere
  // to be — a claimed invite included, or a teammate would get two places.
  let signedUpWorkspaceId = null;
  // CVL-716(g): a seat this read finds is the gate's answer too, so a member's sign-in reads membership once.
  let member;
  if (exchange.emailConfirmed && !claimedSeat && !isOwnerEmail(exchange.email)) {
    if (await hasMembership(exchange.userId)) {
      member = true;
    } else {
      const provisioned = await provisionAtSignIn({
        userId: exchange.userId,
        email: exchange.email,
        origin: app,
      });
      // No half-state: no workspace, so no cookie. Trying again is safe.
      if (!provisioned.ok) return bounce('provision_failed');
      // A signup is the call that CREATED the workspace; an idempotent repeat
      // (a retried callback) found one already there and is not a second signup.
      if (provisioned.created) signedUpWorkspaceId = provisioned.workspaceId;
    }
  }

  const gate = await gateSignIn({
    userId: exchange.userId,
    email: exchange.email,
    emailConfirmed: exchange.emailConfirmed,
    member,
  });
  // Refused identity: NO cookie — the GoTrue row stays inert.
  if (!gate.allowed) return bounce('not_allowed', exchange.email);

  // S34 — THE SIGNUP STITCH, only once the gate has admitted this sign-in: the
  // internal tag on every sign-in, and on a signup the attribution row and the
  // free-scan claim (gate.mjs stitchAtSignIn). It never refuses anyone. The
  // parked scan cookie is spent here either way; an existing member's scan is
  // still claimed by the SEO room's own first-load claim in that browser.
  const pendingScanId = readPendingScan(req);
  // Admin A3: a `?promo=` link's code, redeemed now that the account exists.
  // Best effort: the outcome rides to the app as `?promo_status=` (a word, never
  // a figure — the app reads what was applied from the server) and a refusal
  // never costs the sign-in. CVL-587: a sign-up's code goes through the one
  // sign-up module with the rest of the sign-up; a member's is redeemed here.
  const pendingPromo = readPendingPromo(req);
  const signup = await stitchAtSignIn({
    req,
    provider,
    userId: exchange.userId,
    email: exchange.email,
    signedUpWorkspaceId,
    pendingScanId,
    promo: pendingPromo,
    origin: app,
  });
  const signupCohort = signup?.cohort ?? null;
  const promoStatus = signup?.promoStatus
    ?? (pendingPromo && !signup ? await redeemPromoAtSignIn({ userId: exchange.userId, code: pendingPromo }) : null);

  // An app connecting over OAuth sent this browser to sign in first
  // (apps/mcp-server/lib/oauth/authorize.ts); it goes back to the consent
  // screen, never anywhere else — only the authorize path is followed.
  const oauthNext = oauthReturnPath(readCookie(req, 'cvl_oauth_next'));
  // A sign-in carrying a free scan opens on that scan's findings, not on Home
  // (fix batch 2026-10-10): a signup's was claimed just above, and a member's is
  // claimed by the room's own first-load claim there.
  const promoQuery = promoStatus ? `?promo_status=${encodeURIComponent(promoStatus)}` : '';
  // CVL-716(g): /app, never /app/, which only 308s to /app (trailingSlash: false): one hop fewer after Google.
  const landing = pendingScanId ? `${app}/app${promoQuery}${SCAN_FINDINGS}` : `${app}/app${promoQuery}`;
  await returned(signedUpWorkspaceId ? 'new_account' : claimedSeat ? 'joined_team' : 'existing_account', undefined, exchange.userId);
  return redirect(res, oauthNext ? `${app}${oauthNext}` : landing, {
    'set-cookie': [
      // CVL-618: the account cookie and the refresh cookie, both for 30 days (session-renew.mjs renews them).
      ...sessionCookieHeaders(exchange.accessToken, exchange.refreshToken),
      clearLegacyAccountCookieHeader(),
      ...(oauthNext ? ['cvl_oauth_next=; Path=/; Max-Age=0; SameSite=Lax; Secure'] : []),
      clearStateCookieHeader(),
      ...(inviteToken ? [clearInviteCookieHeader()] : []),
      ...(pendingScanId ? [clearScanCookieHeader()] : []),
      ...(pendingPromo ? [clearPromoCookieHeader()] : []),
      // CVL-617: the account this request created, unless it is the owner's own: its first landing counts in Ads.
      ...(signupCohort === 'external' ? [adsSignupCookieHeader()] : []),
    ],
    'cache-control': 'no-store',
  });
}

/** The OAuth consent path a signed-out connect left behind, or null. Only
 *  `/oauth/authorize?…`, the device page `/app/device` (S16) or the Shopify
 *  link page `/shopify/link` (T15, the bare path only) on this origin is ever
 *  followed. */
export function oauthReturnPath(raw) {
  if (!raw) return null;
  let value;
  try { value = decodeURIComponent(raw); } catch { return null; }
  if (value === '/shopify/link') return value;
  // Always appended to this origin, so a path cannot leave it; the prefix keeps
  // it to the consent screen or the device page, and CR/LF/backslash never
  // reach a Location header.
  return /^\/(oauth\/authorize\?|app\/device(\?|$))/.test(value) && !/[\r\n\\]/.test(value) ? value : null;
}
