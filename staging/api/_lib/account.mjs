import {
  createHmac,
  createPublicKey,
  timingSafeEqual,
  verify as verifySignature,
} from 'node:crypto';
import { gatePool } from './gate.mjs';

/**
 * Account layer — port of `.archive/web/lib/account.ts` (CVL-64) for the
 * staging Vercel functions. A Supabase Auth access token (JWT) in an HttpOnly
 * cookie identifies the account; verification is server-side, no round-trip
 * to GoTrue per request.
 *
 * TWO SIGNING SCHEMES, because the tokens come from two places:
 *  - ES256/RS256 with a `kid`, which is what SUPABASE ISSUES. The project
 *    publishes the public half at /auth/v1/.well-known/jwks.json; fetched
 *    once and kept (this was the production outage of 2026-08-13: an
 *    HS256-only verifier rejected every Supabase-signed cookie).
 *  - HS256 against SUPABASE_JWT_SECRET (legacy project signing keys).
 *
 * DELIBERATE DEVIATION from the archive: NO per-boot random-secret fallback.
 * Serverless runs many instances; a per-instance random secret would mean a
 * token minted by one instance fails on the next, and worse, it silently
 * masks a missing SUPABASE_JWT_SECRET. Missing secret here = every HS256
 * verify fails closed.
 */

export const ACCOUNT_COOKIE_NAME = '__Host-cvl_account';

function getSecret() {
  const fromEnv = process.env.SUPABASE_JWT_SECRET;
  return fromEnv && fromEnv.length > 0 ? fromEnv : null;
}

// Pinned on globalThis so the JWKS cache survives module re-instantiation
// (same reason as the archive's session secret pinning).
const GLOBAL_JWKS_KEY = '__cvlStagingJwks__';
const GLOBAL_JWKS_FETCHED_KEY = '__cvlStagingJwksFetchedAt__';
const g = globalThis;

/** A `kid` we have never seen means the project rotated its signing key — but
 *  it is also what a forged header carries, and that must not buy an outbound
 *  fetch per request. One refetch a minute serves the rotation and caps the
 *  forgery. */
const JWKS_REFETCH_MS = 60_000;

/** The public key the Supabase project publishes under this `kid`, or null. */
async function projectPublicKey(kid) {
  const cache = (g[GLOBAL_JWKS_KEY] ??= new Map());
  const cached = cache.get(kid);
  if (cached) return cached;

  const baseUrl = process.env.SUPABASE_URL?.replace(/\/$/, '');
  if (!baseUrl) return null;
  const lastFetch = g[GLOBAL_JWKS_FETCHED_KEY] ?? 0;
  const inflightKey = '__cvlStagingJwksInflight__';
  if (Date.now() - lastFetch >= JWKS_REFETCH_MS && !g[inflightKey]) {
    g[GLOBAL_JWKS_FETCHED_KEY] = Date.now();
    g[inflightKey] = (async () => {
      try {
        const res = await fetch(`${baseUrl}/auth/v1/.well-known/jwks.json`, { signal: AbortSignal.timeout(5_000) }); // C11: 5 s cap
        if (!res.ok) return;
        const { keys } = await res.json();
        for (const jwk of keys ?? []) {
          if (typeof jwk.kid !== 'string') continue;
          cache.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
        }
      } catch {}
    })().finally(() => { delete g[inflightKey]; });
  }
  if (g[inflightKey]) await g[inflightKey];
  return cache.get(kid) ?? null;
}

/** Test seam: forget the fetched key set, so a case starts from a cold cache. */
export function resetProjectKeysForTesting() {
  delete g[GLOBAL_JWKS_KEY];
  delete g[GLOBAL_JWKS_FETCHED_KEY];
  delete g.__cvlStagingJwksInflight__;
}

/**
 * Verify an access token: signature + exp; extract sub/email claims, plus the
 * display claims the session endpoint reflects (name, provider).
 * Returns { userId, email, name, provider } or null. `allowExpired`: the signature and claims still hold, the expiry
 * does not; only session renewal asks (CVL-618 F-01: a session it may renew must be one we signed in).
 */
export async function verifyAccountToken(token, { allowExpired = false } = {}) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  const signed = `${header}.${payload}`;
  const given = Buffer.from(signature, 'base64url');

  let head;
  try {
    head = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  // The algorithm is read from the token, so the accepted set is closed here:
  // "none", and anything else we have no verifier for, is a rejection.
  if (head.alg === 'HS256') {
    const secret = getSecret();
    if (!secret) return null; // no secret configured -> fail closed, no fallback
    const expected = createHmac('sha256', secret).update(signed).digest();
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  } else if (head.alg === 'ES256' || head.alg === 'RS256') {
    if (typeof head.kid !== 'string') return null;
    const key = await projectPublicKey(head.kid);
    if (!key) return null;
    // A JWT carries an ES signature as raw r‖s, not as the DER sequence
    // node:crypto verifies by default.
    const verifier = head.alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key;
    if (!verifySignature('sha256', Buffer.from(signed), verifier, given)) return null;
  } else {
    return null;
  }

  let claims;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  // Admin A7 (decisions §4): only a Supabase session token opens this door. A
  // token for any other audience — 'cvl-view-as' above all — is refused here
  // whoever signed it; view-as is read through its own cookie and key.
  if (claims.aud !== 'authenticated') return null;
  if (typeof claims.sub !== 'string' || typeof claims.email !== 'string') return null;
  if (typeof claims.exp !== 'number' || (!allowExpired && claims.exp <= Math.floor(Date.now() / 1000))) return null;

  const meta = claims.user_metadata ?? {};
  const name =
    typeof meta.full_name === 'string' ? meta.full_name
    : typeof meta.name === 'string' ? meta.name
    : null;
  const provider =
    typeof claims.app_metadata?.provider === 'string' ? claims.app_metadata.provider : null;
  return { userId: claims.sub, email: claims.email, name, provider };
}

// SameSite=Lax: the account cookie is first-party only (app + APIs on our
// origin). It must never ride along on cross-site posts.
// The `__Host-` prefix (admin decisions §3, R4): the browser accepts this
// cookie only with Secure, Path=/ and NO Domain, so it is host-only by
// construction and no subdomain or plain-http page can plant or widen it.
// CVL_COOKIE_DOMAIN is gone; nothing here reads any environment.
const ACCOUNT_COOKIE_ATTRS = ['Path=/', 'HttpOnly', 'SameSite=Lax', 'Secure'];

// The name this cookie had before the rename. Every sign-in and sign-out
// expires it, so a stale copy does not linger in the browser.
const LEGACY_ACCOUNT_COOKIE_NAME = 'cvl_account';

/** @param {number} [maxAgeSeconds] session cookie when omitted */
export function accountCookieHeader(token, maxAgeSeconds) {
  const attrs = [`${ACCOUNT_COOKIE_NAME}=${token}`, ...ACCOUNT_COOKIE_ATTRS];
  if (Number.isFinite(maxAgeSeconds)) attrs.push(`Max-Age=${Math.floor(maxAgeSeconds)}`);
  return attrs.join('; ');
}

export function clearAccountCookieHeader() {
  return [`${ACCOUNT_COOKIE_NAME}=`, ...ACCOUNT_COOKIE_ATTRS, 'Max-Age=0'].join('; ');
}

/**
 * CVL-618 (owner, 2026-10-30): STAY SIGNED IN. The access token lives an hour (prod jwt_exp 3600); the refresh token
 * GoTrue hands back with it rides in its own cookie, and both live 30 days, renewed on every use (session-renew.mjs).
 * Never a browser-session cookie, so a closed tab or phone signs nobody out. Same attributes as the account cookie:
 * HttpOnly, so the refresh token never reaches JS.
 */
export const REFRESH_COOKIE_NAME = '__Host-cvl_refresh';
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/** Every sign-in sets these: the account cookie and the refresh cookie, both for 30 days. With no refresh token the
 *  refresh cookie is CLEARED, so a previous account's cannot renew this browser back into it (review of #1791). */
export function sessionCookieHeaders(accessToken, refreshToken) {
  return [
    accountCookieHeader(accessToken, SESSION_MAX_AGE_SECONDS),
    [`${REFRESH_COOKIE_NAME}=${refreshToken ?? ''}`, ...ACCOUNT_COOKIE_ATTRS, `Max-Age=${refreshToken ? SESSION_MAX_AGE_SECONDS : 0}`].join('; '),
  ];
}

/** Sign-out (and a refresh GoTrue refuses) clears both. */
export function clearSessionCookieHeaders() {
  return [clearAccountCookieHeader(), [`${REFRESH_COOKIE_NAME}=`, ...ACCOUNT_COOKIE_ATTRS, 'Max-Age=0'].join('; ')];
}

/** Expires the pre-rename `cvl_account` cookie. Never read anywhere. */
export function clearLegacyAccountCookieHeader() {
  return [`${LEGACY_ACCOUNT_COOKIE_NAME}=`, ...ACCOUNT_COOKIE_ATTRS, 'Max-Age=0'].join('; ');
}

/** Read one cookie by name from a Node request's Cookie header, or null. */
export function readCookie(req, name) {
  const header = req.headers?.cookie;
  if (!header) return null;
  for (const pair of header.split(';')) {
    const [cookieName, ...rest] = pair.trim().split('=');
    if (cookieName === name) {
      const value = rest.join('=');
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

/** Extract the raw account token from a request, or null. */
export function readAccountToken(req) {
  return readCookie(req, ACCOUNT_COOKIE_NAME);
}

/**
 * Is the session this token names still open? Port of
 * packages/db/src/account-session.ts (security audit 2026-10-10): signing out
 * deletes the Supabase session, and a copied token used to work until expiry.
 * No session claim, no pool, or a failed query keeps the signature check alone,
 * as before. ponytail: an open answer is cached 30 s per instance.
 */
const SESSION_OPEN_MS = 30_000;
const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function sessionOpen(token) {
  let sid;
  try {
    sid = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')).session_id;
  } catch {
    return true;
  }
  if (typeof sid !== 'string' || !SESSION_UUID.test(sid)) return true;
  const seen = (g.__cvlAccountSessionsOpen__ ??= new Map());
  const at = seen.get(sid);
  if (at !== undefined && Date.now() - at < SESSION_OPEN_MS) return true;
  const pool = gatePool();
  if (!pool) return true;
  let open;
  try {
    open = (await pool.query('select 1 from auth.sessions where id = $1::uuid', [sid])).rows.length > 0;
  } catch {
    // H12 (SPEED-SCALE-BUILD): a lookup that cannot answer refuses — fail closed.
    return false;
  }
  if (!open) {
    seen.delete(sid);
    return false;
  }
  if (seen.size >= 10_000) seen.clear();
  seen.set(sid, Date.now());
  return true;
}

/** The authenticated account for a request, or null (missing/invalid token,
 *  or a signed-out session). */
export async function readAccount(req) {
  const token = readAccountToken(req);
  if (!token) return null;
  const account = await verifyAccountToken(token);
  if (account === null) return null;
  return (await sessionOpen(token)) ? account : null;
}
