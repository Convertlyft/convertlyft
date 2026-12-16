import {
  ACCOUNT_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  clearSessionCookieHeaders,
  readCookie,
  sessionCookieHeaders,
  verifyAccountToken,
} from './account.mjs';
import { oauthEnv, oauthFetch } from './oauth.mjs';
import { forwardedFor } from './gotrue-forwarded.mjs';
import { clientIp, rateLimit } from './rate-limit.mjs';

/**
 * CVL-618 (owner, 2026-10-30): STAY SIGNED IN. A request whose access token has expired, or expires within 5
 * minutes, and that carries the refresh cookie is renewed ONCE at GoTrue (/token?grant_type=refresh_token) before it
 * is served: both rotated cookies are set on the answer, and the request's own Cookie header is rewritten, so every
 * reader behind it (readAccount, connect-server, the archived handlers, seo-authz) sees the new token and serves
 * that user. Every use renews the 30 days, so someone who uses the app once a month is never signed out.
 *
 * SIGNED OUT ONLY ON GoTrue's DEFINITE ANSWER (review of #1791): an error_code in SIGNED_OUT (the token is gone,
 * used past its reuse interval, the session or user ended): both cookies are cleared and the request is signed out,
 * as before. ANYTHING ELSE keeps the cookies for the next request and serves this one signed out: GoTrue's 409
 * "too many concurrent token refresh requests" (its 5 s lock, the very burst this exists for), a 429, a 5xx, a
 * gateway 401 with no error_code, no answer in 5 s. Never retried, never looped.
 *
 * NEVER A FREE GoTrue CALL (house rule H8; F-01, owner 2026-10-30: fixed in our code, the project's
 * Sb-Forwarded-For setting stays OFF). GoTrue limits /token for every grant at once (refresh, PKCE, password) under
 * ONE bucket while that setting is off, so a made-up refresh cookie must never reach it:
 *  - a renewal needs an access cookie whose SIGNATURE verifies (verifyAccountToken, expiry ignored) and that expired
 *    no longer ago than the refresh cookie lives (SESSION_MAX_AGE_SECONDS, 30 days; review of #1800): a token from a
 *    session that could no longer be renewed buys no grant. No access cookie, an unsigned or foreign-key one, another
 *    audience or an older one: nothing is sent and no cookie changes;
 *  - this side starts at most RENEW_PER_MIN new grants per VERIFIED USER per minute per instance (a request that
 *    joins a grant already in flight costs nothing; one person needs about one grant per device per hour). Over the
 *    limit, the cookies are kept and the request is served signed out.
 *    ponytail: GoTrue's shared bucket can still be drained by accounts × instances × RENEW_PER_MIN (one signed token
 *    each); a cross-instance store, or Sb-Forwarded-For on, closes it.
 * The grant still carries the sender's address (X-Forwarded-For, Sb-Forwarded-For), harmless while the setting is off.
 *
 * A burst: one grant per refresh token at a time in an instance; a burst spread over instances is covered by
 * GoTrue's own reuse rules (the active token's parent gets the active pair). The admin area (admin-store.mjs) and
 * view-as never come here. The refresh token is never logged, never put in a URL or a body, and never reaches JS.
 */
const RENEW_AHEAD_SECONDS = 5 * 60;
const GRANT_TIMEOUT_MS = 5_000;
export const RENEW_PER_MIN = 5;
const RENEW_RATE = '__cvlSessionRenewRate__';
/** GoTrue v2 error_codes that mean this refresh token will never work again (internal/api/apierrors). */
const SIGNED_OUT = new Set([
  'refresh_token_not_found', 'refresh_token_already_used', 'session_not_found', 'session_expired',
  'user_not_found', 'user_banned', 'validation_failed',
]);

/** The token's exp, read without verifying: only a hint to renew; what is served is verified downstream. */
function expiresAt(token) {
  try {
    const exp = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')).exp;
    return typeof exp === 'number' ? exp : null;
  } catch {
    return null;
  }
}

async function grant(refreshToken, ip) {
  const env = oauthEnv();
  if (!env) return { kind: 'unknown' };
  let res;
  try {
    res = await oauthFetch()(`${env.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: env.anonKey, 'content-type': 'application/json', ...forwardedFor(ip) },
      body: JSON.stringify({ refresh_token: refreshToken }),
      signal: AbortSignal.timeout(GRANT_TIMEOUT_MS),
    });
  } catch {
    console.error('[cvl-auth] session renewal: GoTrue did not answer in time');
    return { kind: 'unknown' };
  }
  const body = await res.json().catch(() => null);
  if (res.ok && typeof body?.access_token === 'string' && typeof body?.refresh_token === 'string') {
    return { kind: 'renewed', accessToken: body.access_token, refreshToken: body.refresh_token };
  }
  const code = typeof body?.error_code === 'string' ? body.error_code : typeof body?.code === 'string' ? body.code : null;
  if (SIGNED_OUT.has(code)) return { kind: 'refused' };
  console.error(`[cvl-auth] session renewal: GoTrue answered ${res.status} ${String(code ?? '').slice(0, 64)}`);
  return { kind: 'unknown' };
}

// ponytail: per-instance, held only while the grant is in flight.
const inFlight = (globalThis.__cvlSessionRenewals__ ??= new Map());
let sharing = true;
/** Tests: off makes every request its own instance, as a burst spread over Vercel instances is. */
export function setRenewSharingForTesting(on) {
  sharing = on;
}
export function resetRenewLimitForTesting() {
  globalThis[RENEW_RATE] = new Map();
}
/** A grant already in flight for this token is joined for free; a NEW one is counted against the verified user first. */
function sharedGrant(refreshToken, ip, userId) {
  const joined = sharing ? inFlight.get(refreshToken) : undefined;
  if (joined) return joined;
  if (!rateLimit(`renew:${userId}`, RENEW_PER_MIN, Date.now(), RENEW_RATE).ok) return Promise.resolve({ kind: 'unknown' });
  if (!sharing) return grant(refreshToken, ip);
  const pending = grant(refreshToken, ip).finally(() => inFlight.delete(refreshToken));
  inFlight.set(refreshToken, pending);
  return pending;
}

/** The request's Cookie header with these cookies replaced (or dropped, for a null value). */
function rewriteRequestCookies(req, values) {
  const kept = String(req.headers?.cookie ?? '')
    .split(';')
    .map((pair) => pair.trim())
    .filter((pair) => pair && !Object.hasOwn(values, pair.split('=')[0]));
  for (const [name, value] of Object.entries(values)) if (value !== null) kept.push(`${name}=${value}`);
  if (kept.length > 0) req.headers.cookie = kept.join('; ');
  else delete req.headers.cookie;
}

/**
 * Set these cookies on the answer, FIRST: a cookie the handler sets afterwards (sign-out's clearing, a sign-in's new
 * pair) comes after them and wins, and one it sets for another name is kept beside them. setHeader and writeHead are
 * both wrapped, because a handler may replace the whole Set-Cookie list with either.
 */
function setFirst(res, cookies) {
  if (!res.cvlRenewedCookies) {
    res.cvlRenewedCookies = [];
    const own = (value) => [...res.cvlRenewedCookies, ...[].concat(value ?? []).filter((c) => !res.cvlRenewedCookies.includes(c))];
    const setHeader = res.setHeader.bind(res);
    res.setHeader = (name, value) => setHeader(name, String(name).toLowerCase() === 'set-cookie' ? own(value) : value);
    if (typeof res.writeHead === 'function') {
      const writeHead = res.writeHead.bind(res);
      res.writeHead = (status, ...rest) => {
        const headers = rest.find((r) => r && typeof r === 'object' && !Array.isArray(r));
        for (const name of Object.keys(headers ?? {})) if (name.toLowerCase() === 'set-cookie') headers[name] = own(headers[name]);
        return writeHead(status, ...rest);
      };
    }
  }
  res.cvlRenewedCookies.push(...cookies);
  res.setHeader('set-cookie', [].concat(res.getHeader?.('set-cookie') ?? []));
}

function signOut(req, res) {
  setFirst(res, clearSessionCookieHeaders());
  rewriteRequestCookies(req, { [ACCOUNT_COOKIE_NAME]: null, [REFRESH_COOKIE_NAME]: null });
}

/** Renew this request's session if it needs it (see the header). Call before anything reads the account cookie. */
export async function renewSession(req, res) {
  if (res.headersSent) return; // too late to set a cookie: every caller renews before it writes
  const token = readCookie(req, ACCOUNT_COOKIE_NAME);
  const refresh = readCookie(req, REFRESH_COOKIE_NAME);
  const exp = token ? expiresAt(token) : null;
  const now = Math.floor(Date.now() / 1000);
  if (token && exp !== null && exp - now > RENEW_AHEAD_SECONDS) return;
  if (!refresh) {
    // Expired, with nothing to renew it: signed out, as before, and the dead cookie goes.
    if (token && exp !== null && exp <= now) signOut(req, res);
    return;
  }
  // F-01: only a session we signed in, still inside the refresh cookie's life, may be renewed; anything else never
  // reaches GoTrue and changes nothing. `exp` is the verified token's own (the same payload the signature covers).
  const account = token ? await verifyAccountToken(token, { allowExpired: true }) : null;
  if (!account || exp === null || exp < now - SESSION_MAX_AGE_SECONDS) return;
  const out = await sharedGrant(refresh, clientIp(req), account.userId);
  if (out.kind === 'renewed') {
    setFirst(res, sessionCookieHeaders(out.accessToken, out.refreshToken));
    rewriteRequestCookies(req, { [ACCOUNT_COOKIE_NAME]: out.accessToken, [REFRESH_COOKIE_NAME]: out.refreshToken });
  } else if (out.kind === 'refused') {
    signOut(req, res);
  }
}
