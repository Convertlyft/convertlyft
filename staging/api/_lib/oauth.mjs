import { createHash, randomBytes } from 'node:crypto';
import { readCookie } from './account.mjs';
import { forwardedFor } from './gotrue-forwarded.mjs';

/**
 * OAuth spine — port of `.archive/web/lib/google-auth.ts` (CVL-129/130),
 * trimmed: NO invite material rides the flow on staging. Server-side PKCE
 * against Supabase GoTrue, no SDK. The browser only ever sees the authorize
 * URL and a `?code=`; the verifier lives in an HttpOnly cookie and the
 * exchange happens in the callback function, so the access token never
 * appears in a URL, a Referer or the browser history.
 *
 * The verifier cookie is also the login-CSRF defence: an attacker who
 * completes their OWN consent and replays the resulting code at a victim's
 * browser cannot exchange it — GoTrue bound that code to the attacker's
 * verifier, and the victim's cookie holds a different one (or none).
 */

export const OAUTH_PROVIDERS = new Set(['google', 'github']);

/**
 * An HTTP header value carries no CR, LF or NUL, and nothing above U+00FF.
 * `fetch` refuses all four SYNCHRONOUSLY, before it opens a socket.
 */
function headerSafe(value) {
  return !/[\r\n\0]/.test(value) && !/[^\u0000-\u00ff]/.test(value);
}

/**
 * Configured Supabase or nothing — no provider button without it.
 *
 * "Configured" includes USABLE, and that distinction is the 2026-08-25 staging
 * outage. The anon key rides as the `apikey` HEADER on every GoTrue call, and
 * the key stored on the staging project could not be one — so `fetch` threw a
 * TypeError before any socket opened, `exchangePkceCode` reported it as
 * unreachability, and the owner was sent all the way to Google and back to be
 * told nothing. Measured that day: production's callback paid a 266 ms round
 * trip to GoTrue and logged `exchange failed (404)`; staging's answered 14 ms
 * FASTER than its own start route and logged `could not reach Supabase Auth`,
 * while the same runtime fetched the project's JWKS in 520 ms. Same code, same
 * host — the key was the only difference.
 *
 * So the refusal moves HERE, where it is the typed 503 the sign-in card
 * already renders, `verify-deploy.mjs` already fails a deploy on, and nobody is
 * sent to a consent screen with a credential we cannot send. Outer whitespace
 * (and a BOM) is trimmed rather than refused: `fetch` normalises those away
 * itself, so refusing them would break a key that works today.
 */
export function oauthEnv() {
  const url = process.env.SUPABASE_URL;
  const anonKey = (process.env.SUPABASE_ANON_KEY ?? '').trim();
  if (!url || !anonKey) return null;
  if (!headerSafe(anonKey)) {
    console.error(
      'SUPABASE_ANON_KEY cannot be sent as an HTTP header — the stored value carries a line break, a NUL or a non-Latin-1 character. Sign-in is off until it is re-set.',
    );
    return null;
  }
  return { supabaseUrl: url.replace(/\/$/, ''), anonKey };
}

/** The staging app origin — configuration, never the request's word (a proxy
 *  host would mint a redirect_to GoTrue's allowlist has never heard of). */
export function appUrl() {
  return (process.env.CONVERTLYFT_APP_URL ?? '').replace(/\/$/, '');
}

export function mintCodeVerifier() {
  return randomBytes(32).toString('base64url');
}

export function oauthAuthorizeUrl(env, provider, verifier, redirectTo) {
  const url = new URL(`${env.supabaseUrl}/auth/v1/authorize`);
  url.searchParams.set('provider', provider);
  url.searchParams.set('redirect_to', redirectTo);
  url.searchParams.set(
    'code_challenge',
    createHash('sha256').update(verifier).digest('base64url'),
  );
  url.searchParams.set('code_challenge_method', 's256');
  return url.toString();
}

// --- Verifier cookie across the consent round-trip ---------------------------

/**
 * `__Host-` on purpose: the verifier cookie is the flow's CSRF binding, and a
 * host-only cookie an attacker can shadow from a sibling subdomain
 * (Domain=.convertlyft.example) would let them plant their OWN verifier and sign
 * a victim into the attacker's account. The prefix makes the browser refuse
 * any Domain-scoped impostor. The price is Path=/ (the prefix requires it).
 */
export const OAUTH_STATE_COOKIE = '__Host-cvl_oauth';

/** One consent round-trip's worth of life. */
const STATE_COOKIE_ATTRS = 'Path=/; HttpOnly; SameSite=Lax; Secure';

export function stateCookieHeader(verifier) {
  return `${OAUTH_STATE_COOKIE}=${verifier}; ${STATE_COOKIE_ATTRS}; Max-Age=600`;
}

export function clearStateCookieHeader() {
  return `${OAUTH_STATE_COOKIE}=; ${STATE_COOKIE_ATTRS}; Max-Age=0`;
}

/** The parked PKCE verifier from the request's cookies, or null. */
export function readVerifier(req) {
  return readCookie(req, OAUTH_STATE_COOKIE);
}

// --- Invite token across the consent round-trip (TEAM-INVITES S4) -------------

/**
 * An invite link's token, parked for the length of one consent round-trip so
 * the callback can claim it BEFORE the sign-in gate. Its own cookie rather than
 * a field in the verifier's: the verifier is the CSRF binding and stays a bare
 * random value. `__Host-` for the same reason the verifier is — a sibling
 * subdomain must not be able to plant a token of its choosing. The token never
 * enters a URL GoTrue or the provider sees.
 */
export const INVITE_COOKIE = '__Host-cvl_invite';

/** A link token as we mint it (base64url) or as a legacy invite carried it (uuid). */
export function isInviteToken(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,200}$/.test(value);
}

export function inviteCookieHeader(token) {
  return `${INVITE_COOKIE}=${token}; ${STATE_COOKIE_ATTRS}; Max-Age=600`;
}

export function clearInviteCookieHeader() {
  return `${INVITE_COOKIE}=; ${STATE_COOKIE_ATTRS}; Max-Age=0`;
}

/** The parked invite token, or null when absent or not token-shaped. */
export function readInviteToken(req) {
  const value = readCookie(req, INVITE_COOKIE);
  return isInviteToken(value) ? value : null;
}

// --- Pending free scan across the consent round-trip (S34) --------------------

/**
 * The free scan a visitor watched on /seo-audit, parked for one consent
 * round-trip so the callback can store it on the signup and claim it there —
 * I3's D4, "carry the scan id in OAuth state". Before this the claim depended
 * on the same browser's localStorage and on the SEO room's first load, which
 * silently lost every cross-device signup.
 *
 * Its own cookie for the invite token's reasons: the verifier stays a bare
 * random value, `__Host-` stops a sibling subdomain planting a scan id of its
 * choosing, and the id never enters a URL GoTrue or the provider sees. The
 * same ten minutes as the verifier.
 */
export const SCAN_COOKIE = '__Host-cvl_scan';

/** A spider run id as the spider mints them (`randomUUID()` in createRun). */
export function isScanId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function scanCookieHeader(scanId) {
  return `${SCAN_COOKIE}=${scanId}; ${STATE_COOKIE_ATTRS}; Max-Age=600`;
}

export function clearScanCookieHeader() {
  return `${SCAN_COOKIE}=; ${STATE_COOKIE_ATTRS}; Max-Age=0`;
}

/** The parked scan id, or null when absent or not run-id-shaped. */
export function readPendingScan(req) {
  const value = readCookie(req, SCAN_COOKIE);
  return isScanId(value) ? value : null;
}

// --- A promo code across the consent round-trip (admin A3, 0255) ------------

/**
 * A `?promo=CODE` link, parked for one consent round-trip so the callback can
 * redeem it once the billing account exists (decisions §6.2: stored before
 * sign-up, redeemed after, never blocks it). Its own `__Host-` cookie for the
 * invite token's reasons. Only the shape is checked here; the one validator
 * (packages/db/src/promo.ts) decides everything else at the callback.
 */
export const PROMO_COOKIE = '__Host-cvl_promo';

export function isPromoCode(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{2,38}[A-Za-z0-9]$/.test(value);
}

export function promoCookieHeader(code) {
  return `${PROMO_COOKIE}=${code}; ${STATE_COOKIE_ATTRS}; Max-Age=600`;
}

export function clearPromoCookieHeader() {
  return `${PROMO_COOKIE}=; ${STATE_COOKIE_ATTRS}; Max-Age=0`;
}

/** The parked code, or null when absent or not code-shaped. */
export function readPendingPromo(req) {
  const value = readCookie(req, PROMO_COOKIE);
  return isPromoCode(value) ? value : null;
}

// --- Request helpers (Vercel [provider] segment / raw URL) -------------------

/** The provider this request addresses, or null when not an offered one. */
export function providerFromRequest(req) {
  const fromQuery = req.query?.provider;
  if (typeof fromQuery === 'string') {
    return OAUTH_PROVIDERS.has(fromQuery) ? fromQuery : null;
  }
  const match = /\/auth\/([^/?#]+)\/(?:start|callback)/.exec(req.url ?? '');
  const provider = match?.[1] ?? null;
  return provider !== null && OAUTH_PROVIDERS.has(provider) ? provider : null;
}

/** One query parameter, from Vercel's parsed req.query or the raw URL. */
export function queryParam(req, name) {
  const fromQuery = req.query?.[name];
  if (typeof fromQuery === 'string') return fromQuery;
  try {
    return new URL(req.url ?? '/', 'http://placeholder').searchParams.get(name);
  } catch {
    return null;
  }
}

// --- PKCE exchange -----------------------------------------------------------

/** Test seam for the upstream GoTrue calls, globalThis-pinned — vitest resets
 *  the module registry between files. */
const FETCH_KEY = '__cvlStagingOauthFetch__';
const g = globalThis;

export function setOAuthFetchForTesting(fetcher) {
  if (fetcher) g[FETCH_KEY] = fetcher;
  else delete g[FETCH_KEY];
}

export function oauthFetch() {
  return g[FETCH_KEY] ?? fetch;
}

/**
 * Exchange the callback's `?code=` for a session, server-side, bound to the
 * parked verifier. Returns
 *   { ok: true, userId, email, emailConfirmed, accessToken, refreshToken, expiresAt } |
 *   { ok: false, error }   — error text stays server-side (logs only).
 */
export async function exchangePkceCode(env, code, verifier, ip) {
  let res;
  try {
    res = await oauthFetch()(`${env.supabaseUrl}/auth/v1/token?grant_type=pkce`, {
      method: 'POST',
      // GoTrue limits /token per X-Forwarded-For: the sender's address, never Vercel's (H8; review of #1791).
      headers: { apikey: env.anonKey, 'content-type': 'application/json', ...forwardedFor(ip) },
      body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
    });
  } catch (error) {
    // NAME IT. A bare `catch` here called every failure unreachability,
    // including the TypeError `fetch` throws for a request it refuses to send
    // at all — a config fault wearing a network fault's clothes, and on
    // 2026-08-25 that wording sent the search after a network that was never
    // down. The person still sees one word; this text is for the log.
    return { ok: false, error: `could not reach Supabase Auth: ${error?.message ?? error}` };
  }
  if (!res.ok) {
    // GoTrue's wording stays server-side; the callback only redirects anyway.
    return { ok: false, error: `Supabase Auth exchange failed (${res.status})` };
  }
  const payload = await res.json().catch(() => null);
  const userId = payload?.user?.id;
  const email = payload?.user?.email;
  if (!payload?.access_token || typeof userId !== 'string' || typeof email !== 'string') {
    return { ok: false, error: 'Supabase Auth exchange returned no session' };
  }
  return {
    ok: true,
    userId,
    email,
    // Whether GoTrue reports the address as confirmed. Sign-up through the
    // callback provisions on nothing less (MVP-LAUNCH S4).
    emailConfirmed:
      typeof payload.user.email_confirmed_at === 'string' && payload.user.email_confirmed_at !== '',
    accessToken: payload.access_token,
    /** Kept in the HttpOnly __Host-cvl_refresh cookie by the customer callback (CVL-618), server-side by the admin
     *  sign-in (staging/api/admin/auth/callback.mjs). Never in a URL, a body or a log. */
    refreshToken: typeof payload.refresh_token === 'string' ? payload.refresh_token : null,
    /** epoch seconds, or null when GoTrue omitted it */
    expiresAt: typeof payload.expires_at === 'number' ? payload.expires_at : null,
  };
}
