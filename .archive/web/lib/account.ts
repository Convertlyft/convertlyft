import {
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as verifySignature,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto';
import { accountSessionOpen, getDb, sessionIdOfToken } from '@convertlyft/db';

/**
 * Account layer (CVL-64 / S1): a Supabase Auth access token (JWT) in an
 * HttpOnly cookie identifies the ACCOUNT, distinct from the per-workspace
 * cvl_session cookie (which stays the workspace selector). Verification is
 * server-side — no round-trip to GoTrue on every request.
 *
 * TWO SIGNING SCHEMES, because the tokens come from two places:
 *  - ES256/RS256 with a `kid`, which is what SUPABASE ISSUES. The project
 *    publishes the public half at /auth/v1/.well-known/jwks.json; we fetch it
 *    once and keep it. This was the production outage of 2026-08-13: the
 *    verifier only knew HS256, so signup set a cookie that every subsequent
 *    request rejected, and /onboarding bounced the new account to /signin.
 *  - HS256 against SUPABASE_JWT_SECRET, which is what lib/auth-provider's
 *    LOCAL provider mints for dev and tests. With the env secret unset a
 *    random per-boot secret is used, and nothing outside the process can
 *    forge one.
 */

export interface Account {
  userId: string;
  email: string;
  /** H3: epoch seconds of the sign-in behind this token — the latest `amr`
   *  timestamp GoTrue stamped, else the token's `iat`. */
  signedInAt?: number;
  /** H3: the token came from a password-reset (recovery) link. */
  recovery?: boolean;
  /** CVL-704: the token claims an `otp` sign-in. That only narrows: reset/confirm takes it after the server's rows agree. */
  otp?: boolean;
  /** H7: the token's assurance level — 'aal2' once the second factor passed. */
  aal?: string;
}

/** H3 (SPEED-SCALE-BUILD): the 15-minute rule, shared with the OAuth door
 *  (packages/db account-session.ts). */
export { RECENT_SIGN_IN_SECONDS, signedInRecently } from '@convertlyft/db';

export const ACCOUNT_COOKIE_NAME = '__Host-cvl_account';

// Pinned on globalThis for the same reason as the session secret (lib/
// session.ts): Next instantiates modules per route graph, so a module-scope
// value would differ between the route that mints and the one that verifies.
const GLOBAL_SECRET_KEY = '__convertlyftAccountJwtSecret__';
const g = globalThis as Record<string, unknown>;

function getSecret(): string {
  const fromEnv = process.env.SUPABASE_JWT_SECRET;
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  if (!g[GLOBAL_SECRET_KEY]) g[GLOBAL_SECRET_KEY] = randomBytes(32).toString('hex');
  return g[GLOBAL_SECRET_KEY] as string;
}

/**
 * Mint an HS256 JWT the verifier accepts. Used by the LOCAL auth provider
 * only (dev/tests) — in production tokens come from Supabase Auth, signed
 * with the same SUPABASE_JWT_SECRET.
 */
export function mintAccountToken(
  userId: string,
  email: string,
  ttlSeconds = 8 * 60 * 60,
  claims: Record<string, unknown> = {},
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({ aud: 'authenticated', sub: userId, email, iat: now, exp: now + ttlSeconds, ...claims }),
  ).toString('base64url');
  const signature = createHmac('sha256', getSecret())
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

const GLOBAL_JWKS_KEY = '__convertlyftAccountJwks__';
const GLOBAL_JWKS_FETCHED_KEY = '__convertlyftAccountJwksFetchedAt__';
/** A `kid` we have never seen means the project rotated its signing key — but
 *  it is also what a forged header carries, and that must not buy an outbound
 *  fetch per request. One refetch a minute serves the rotation and caps the
 *  forgery. */
const JWKS_REFETCH_MS = 60_000;

/** The public key the Supabase project publishes under this `kid`, or null. */
async function projectPublicKey(kid: string): Promise<KeyObject | null> {
  const cache = (g[GLOBAL_JWKS_KEY] ??= new Map<string, KeyObject>()) as Map<string, KeyObject>;
  const cached = cache.get(kid);
  if (cached) return cached;

  const baseUrl = process.env.SUPABASE_URL?.replace(/\/$/, '');
  if (!baseUrl) return null;
  const lastFetch = (g[GLOBAL_JWKS_FETCHED_KEY] as number | undefined) ?? 0;
  if (Date.now() - lastFetch < JWKS_REFETCH_MS) return null;
  g[GLOBAL_JWKS_FETCHED_KEY] = Date.now();

  try {
    const res = await fetch(`${baseUrl}/auth/v1/.well-known/jwks.json`, { signal: AbortSignal.timeout(5_000) }); // C11: 5 s cap
    if (!res.ok) return null;
    const { keys } = (await res.json()) as { keys?: JsonWebKey[] };
    for (const jwk of keys ?? []) {
      if (typeof jwk.kid !== 'string') continue;
      cache.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
    }
  } catch {
    // Unreachable or malformed key set: no key, no session. Fail closed.
    return null;
  }
  return cache.get(kid) ?? null;
}

/** Test seam: forget the fetched key set, so a case starts from a cold cache
 *  (same globalThis-pinning reason as the provider seam in lib/auth-provider). */
export function resetProjectKeysForTesting(): void {
  delete g[GLOBAL_JWKS_KEY];
  delete g[GLOBAL_JWKS_FETCHED_KEY];
}

/** Verify an access token: signature + exp; extract sub/email claims. */
export async function verifyAccountToken(token: string): Promise<Account | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts as [string, string, string];
  const signed = `${header}.${payload}`;
  const given = Buffer.from(signature, 'base64url');

  let head: { alg?: unknown; kid?: unknown };
  try {
    head = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as typeof head;
  } catch {
    return null;
  }
  // The algorithm is read from the token, so the accepted set is closed here:
  // "none", and anything else we have no verifier for, is a rejection.
  if (head.alg === 'HS256') {
    const expected = createHmac('sha256', getSecret()).update(signed).digest();
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  } else if (head.alg === 'ES256' || head.alg === 'RS256') {
    if (typeof head.kid !== 'string') return null;
    const key = await projectPublicKey(head.kid);
    if (!key) return null;
    // A JWT carries an ES signature as raw r‖s, not as the DER sequence
    // node:crypto verifies by default.
    const verifier = head.alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' as const } : key;
    if (!verifySignature('sha256', Buffer.from(signed), verifier, given)) return null;
  } else {
    return null;
  }

  let claims: { aud?: unknown; sub?: unknown; email?: unknown; exp?: unknown; iat?: unknown; amr?: unknown; aal?: unknown };
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as typeof claims;
  } catch {
    return null;
  }
  // Audit 2026-10-16: only a sign-in token. A token Supabase (or we) minted for
  // any other audience is refused, as staging/api/_lib/account.mjs already does.
  if (claims.aud !== 'authenticated') return null;
  if (typeof claims.sub !== 'string' || typeof claims.email !== 'string') return null;
  if (typeof claims.exp !== 'number' || claims.exp <= Math.floor(Date.now() / 1000)) return null;
  // GoTrue's `amr`: [{ method: 'password' | 'oauth' | 'recovery' | …, timestamp }].
  const amr = Array.isArray(claims.amr)
    ? (claims.amr as Array<{ method?: unknown; timestamp?: unknown }>).filter((m) => m && typeof m === 'object')
    : [];
  const stamps = amr.map((m) => m.timestamp).filter((t): t is number => typeof t === 'number');
  const signedInAt = stamps.length > 0 ? Math.max(...stamps) : typeof claims.iat === 'number' ? claims.iat : undefined;
  return {
    userId: claims.sub,
    email: claims.email,
    ...(signedInAt === undefined ? {} : { signedInAt }),
    recovery: amr.some((m) => m.method === 'recovery'),
    otp: amr.some((m) => m.method === 'otp'),
    ...(typeof claims.aal === 'string' ? { aal: claims.aal } : {}),
  };
}

// SameSite=Lax: the account cookie is first-party only (dashboard + API on
// our origin). Unlike cvl_session it must NEVER ride along on cross-site
// tracker posts — nothing at ingest reads it.
//
// The `__Host-` prefix (admin decisions §3, R4): the browser accepts this
// cookie only with Secure, Path=/ and NO Domain, so it is host-only by
// construction. CVL_COOKIE_DOMAIN is gone; nothing here reads any environment.
const COOKIE_ATTRS = ['Path=/', 'HttpOnly', 'SameSite=Lax', 'Secure'];

/** The name this cookie had before the rename; expired, never read. */
const LEGACY_ACCOUNT_COOKIE_NAME = 'cvl_account';

export function accountCookieHeader(token: string): string {
  return [`${ACCOUNT_COOKIE_NAME}=${token}`, ...COOKIE_ATTRS].join('; ');
}

export function clearAccountCookieHeader(): string {
  return [`${ACCOUNT_COOKIE_NAME}=`, ...COOKIE_ATTRS, 'Max-Age=0'].join('; ');
}

/**
 * CVL-618 (owner, 2026-10-30): STAY SIGNED IN. The refresh token GoTrue hands back with a session rides in its own
 * HttpOnly cookie, and both cookies live 30 days, so neither is a browser-session cookie. The renewal itself runs in
 * front of every request on the live site (staging/api/_lib/session-renew.mjs; same cookie in account.mjs there).
 */
export const REFRESH_COOKIE_NAME = '__Host-cvl_refresh';
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/** What every sign-in sets: the account cookie and the refresh cookie, 30 days each. With no refresh token the
 *  refresh cookie is CLEARED, so a previous account's cannot renew this browser back into it (review of #1791). */
export function sessionCookieHeaders(accessToken: string, refreshToken: string | null | undefined): string[] {
  const life = `Max-Age=${SESSION_MAX_AGE_SECONDS}`;
  return [
    [`${ACCOUNT_COOKIE_NAME}=${accessToken}`, ...COOKIE_ATTRS, life].join('; '),
    refreshToken ? [`${REFRESH_COOKIE_NAME}=${refreshToken}`, ...COOKIE_ATTRS, life].join('; ') : clearRefreshCookieHeader(),
  ];
}

export function clearRefreshCookieHeader(): string {
  return [`${REFRESH_COOKIE_NAME}=`, ...COOKIE_ATTRS, 'Max-Age=0'].join('; ');
}

/** Expires the pre-rename `cvl_account` cookie, so a stale copy does not linger. */
export function clearLegacyAccountCookieHeader(): string {
  return [`${LEGACY_ACCOUNT_COOKIE_NAME}=`, ...COOKIE_ATTRS, 'Max-Age=0'].join('; ');
}

/** Extract the raw account token from a request's Cookie header. */
export function readAccountToken(req: Request): string | null {
  const header = req.headers.get('cookie');
  if (!header) return null;
  for (const pair of header.split(';')) {
    const [name, ...rest] = pair.trim().split('=');
    if (name === ACCOUNT_COOKIE_NAME) {
      const value = rest.join('=');
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

/**
 * CVL-704 (Orch ruling (b), 10 Nov): an emailed reset link signs in with amr `otp`, never `recovery`.
 *
 * GoTrue's implicit verify flow gives every reset session amr `otp`, so H3's `recovery`-only check refused every real
 * reset link from 12 Oct. reset/confirm now also takes an `otp` session when the server's own rows place its otp
 * sign-in inside the user's latest link's life: at or after auth.users.recovery_sent_at, and no later than
 * GOTRUE_MAILER_OTP_EXP seconds after it.
 *
 * What makes that safe was checked at GOTRUE_CHECKED_VERSION, the version auth.convertlyft.example /health reported
 * on 26 Nov (supabase/auth source at that tag). First v2.197.0 on 10 Nov; v2.198.0 (CVL-953), v2.199.0 re-checked for CVL-1018:
 * - internal/api/mail.go: sendMagicLink, sendPasswordRecovery and adminGenerateLink (magiclink and recovery, one
 *   case) are what set recovery_sent_at. Signup, invite and email change write other columns.
 * - internal/api/verify.go, implicit flow: recovery and magiclink both issue models.OTP.
 * So a magic link to one's own mailbox (GoTrue's /magiclink and /otp, captcha off on prod) can set a password too.
 * A reset allows the same thing: both prove control of the mailbox. A password, oauth or older otp session still
 * cannot.
 * A GoTrue upgrade must re-check both facts. Bugs Lead's post-deploy check asserts /health and the env value.
 */
export const GOTRUE_CHECKED_VERSION = 'v2.199.0';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** GoTrue's mailer_otp_exp (seconds), from GOTRUE_MAILER_OTP_EXP; null when unset or not a positive whole number. */
export function resetLinkLifeSeconds(env: Record<string, string | undefined> = process.env): number | null {
  const raw = env.GOTRUE_MAILER_OTP_EXP ?? '';
  return /^[1-9][0-9]*$/.test(raw) ? Number(raw) : null;
}

/**
 * Whether this session signed in by otp inside its user's latest link's life. This is read from auth.users,
 * auth.sessions and auth.mfa_amr_claims, never from the token's claims. A signed-out session has no rows, so
 * it is false.
 */
export async function otpSessionFromResetLink(userId: string, sessionId: string | null, lifeSeconds: number): Promise<boolean> {
  if (sessionId === null || !UUID.test(userId)) return false;
  const rows = await (await getDb()).rawDriver().query(
    `select 1 from auth.sessions s
       join auth.users u on u.id = s.user_id
       join auth.mfa_amr_claims c on c.session_id = s.id and c.authentication_method = 'otp'
      where s.id = $1::uuid and s.user_id = $2::uuid and u.recovery_sent_at is not null
        and c.created_at >= u.recovery_sent_at and c.created_at <= u.recovery_sent_at + make_interval(secs => $3::int)
      limit 1`,
    [sessionId, userId, lifeSeconds],
  );
  return rows.length > 0;
}

/** The authenticated account for a request, or null (missing/invalid token). */
export async function readAccount(req: Request): Promise<Account | null> {
  const token = readAccountToken(req);
  if (!token) return null;
  const account = await verifyAccountToken(token);
  if (account === null) return null;
  // A signed-out session ends the token now, not at its expiry (audit 2026-10-10).
  return (await accountSessionOpen((await getDb()).rawDriver(), sessionIdOfToken(token))) ? account : null;
}
