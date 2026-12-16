import { createHmac, createPublicKey, timingSafeEqual, verify as verifySignature } from 'node:crypto';
import type http from 'node:http';
import type { EnvMap } from './config.ts';
import { accountSessionOpen, sessionIdOfToken } from '../../../packages/db/src/account-session.ts';

/**
 * IDENTITY FOR connect-server — a faithful port of `staging/api/_lib/account.mjs`
 * (lines 87-138), which is itself the port of `.archive/web/lib/account.ts`.
 *
 * Until Phase 2 this process had NO user identity at all
 * (`docs/design/AUTHZ-INVENTORY.md` §6): a shared secret, plus a `ws` taken from
 * the caller's own request. `X-Owner-Token` said "somebody holds the secret",
 * which is not the same claim as "this is who they are" — and every membership
 * check needs the second one. That secret is now deleted and this file is the
 * only thing standing between a request and a workspace.
 *
 * THE VERIFICATION IS PORTED, NOT REWRITTEN. Same closed `alg` set, same
 * fail-closed HS256, same ieee-p1363 handling for ES256, same `exp` check, same
 * required claims. There are now FOUR copies of it — this one,
 * `.archive/web/lib/account.ts`, `staging/api/_lib/account.mjs` and
 * `apps/web/seo-authz.mjs` (whose header records why the SEO service could not
 * import one of the others). If something here looks wrong it is wrong in four
 * places at once and should be fixed in all four, deliberately — never diverged
 * here.
 *
 * TWO SIGNING SCHEMES, because the tokens come from two places:
 *  - ES256/RS256 with a `kid`, which is what SUPABASE ISSUES. The project
 *    publishes the public half at /auth/v1/.well-known/jwks.json (this was the
 *    production outage of 2026-08-13: an HS256-only verifier rejected every
 *    Supabase-signed cookie).
 *  - HS256 against SUPABASE_JWT_SECRET (legacy project signing keys).
 *
 * TWO DELIBERATE DEVIATIONS from the staging copy, both about WHERE state
 * lives, neither about the crypto:
 *  1. The environment arrives as this service's injected `EnvMap` rather than
 *     `process.env`, because `createConnectServer({ env, store })` is how every
 *     other secret in this process is read, and it is what makes a test
 *     hermetic.
 *  2. The JWKS cache is module-level rather than pinned on `globalThis`. The
 *     staging copy pins because serverless re-instantiates the module; this is
 *     one long-lived process, so a module-level Map IS the pin. It is keyed by
 *     `${baseUrl}\n${kid}` rather than `kid` alone — with the env injected per
 *     server instance, two instances pointed at different Supabase projects
 *     would otherwise share one cache and verify each other's tokens.
 */

export const ACCOUNT_COOKIE_NAME = '__Host-cvl_account';

export interface Account {
  userId: string;
  email: string;
  name: string | null;
  provider: string | null;
  /** H7: the token's assurance level, or null when it carries none. */
  aal?: string | null;
  /** H3: epoch seconds of the sign-in behind this token — the latest `amr`
   *  timestamp GoTrue stamped, else the token's `iat` (.archive/web/lib/account.ts). */
  signedInAt?: number;
}

/** A `kid` we have never seen means the project rotated its signing key — but
 *  it is also what a forged header carries, and that must not buy an outbound
 *  fetch per request. One refetch a minute serves the rotation and caps the
 *  forgery. */
const JWKS_REFETCH_MS = 60_000;

const jwksCache = new Map<string, ReturnType<typeof createPublicKey>>();
let jwksFetchedAt = 0;
let jwksInflight: Promise<void> | null = null;

/** The public key the Supabase project publishes under this `kid`, or null. */
async function projectPublicKey(kid: string, env: EnvMap): Promise<ReturnType<typeof createPublicKey> | null> {
  const baseUrl = env.SUPABASE_URL?.replace(/\/$/, '');
  if (!baseUrl) return null;
  const cacheKey = `${baseUrl}\n${kid}`;
  const cached = jwksCache.get(cacheKey);
  if (cached) return cached;

  if (Date.now() - jwksFetchedAt >= JWKS_REFETCH_MS && !jwksInflight) {
    jwksFetchedAt = Date.now();
    jwksInflight = (async () => {
      try {
        const res = await fetch(`${baseUrl}/auth/v1/.well-known/jwks.json`, { signal: AbortSignal.timeout(5_000) }); // C11: 5 s cap
        if (!res.ok) return;
        const { keys } = (await res.json()) as { keys?: Array<Record<string, unknown>> };
        for (const jwk of keys ?? []) {
          if (typeof jwk.kid !== 'string') continue;
          jwksCache.set(`${baseUrl}\n${jwk.kid}`, createPublicKey({ key: jwk as never, format: 'jwk' }));
        }
      } catch {
        // An unreachable JWKS endpoint is an unverifiable token, not a crash.
      }
    })().finally(() => {
      jwksInflight = null;
    });
  }
  if (jwksInflight) await jwksInflight;
  return jwksCache.get(cacheKey) ?? null;
}

/** Test seam: forget the fetched key set, so a case starts from a cold cache. */
export function resetProjectKeysForTesting(): void {
  jwksCache.clear();
  jwksFetchedAt = 0;
  jwksInflight = null;
}

/**
 * Verify an access token: signature + exp; extract sub/email claims, plus the
 * display claims the session endpoint reflects (name, provider).
 * Returns { userId, email, name, provider } or null.
 */
export async function verifyAccountToken(token: string, env: EnvMap): Promise<Account | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  // The one thing this port had to say that the JS original did not: the length
  // check above is what makes all three defined, and `noUncheckedIndexedAccess`
  // cannot see that. The refusal is still the line above — never this cast.
  const [header, payload, signature] = parts as [string, string, string];
  const signed = `${header}.${payload}`;
  const given = Buffer.from(signature, 'base64url');

  let head: { alg?: unknown; kid?: unknown };
  try {
    head = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  // The algorithm is read from the token, so the accepted set is closed here:
  // "none", and anything else we have no verifier for, is a rejection.
  if (head.alg === 'HS256') {
    const secret = env.SUPABASE_JWT_SECRET;
    if (!secret) return null; // no secret configured -> fail closed, no fallback
    const expected = createHmac('sha256', secret).update(signed).digest();
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  } else if (head.alg === 'ES256' || head.alg === 'RS256') {
    if (typeof head.kid !== 'string') return null;
    const key = await projectPublicKey(head.kid, env);
    if (!key) return null;
    // A JWT carries an ES signature as raw r‖s, not as the DER sequence
    // node:crypto verifies by default.
    const verifier = head.alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' as const } : key;
    if (!verifySignature('sha256', Buffer.from(signed), verifier, given)) return null;
  } else {
    return null;
  }

  let claims: Record<string, unknown>;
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
  if (typeof claims.exp !== 'number' || claims.exp <= Math.floor(Date.now() / 1000)) return null;

  const meta = (claims.user_metadata ?? {}) as Record<string, unknown>;
  const appMeta = (claims.app_metadata ?? {}) as Record<string, unknown>;
  const name =
    typeof meta.full_name === 'string' ? meta.full_name : typeof meta.name === 'string' ? meta.name : null;
  const provider = typeof appMeta.provider === 'string' ? appMeta.provider : null;
  // H7: the assurance level ('aal2' once the second factor passed).
  const aal = typeof claims.aal === 'string' ? claims.aal : null;
  // H3: when this sign-in happened. GoTrue's `amr` is [{ method, timestamp }];
  // a refresh keeps those timestamps, so a refreshed token is not a fresh sign-in.
  const stamps = (Array.isArray(claims.amr) ? (claims.amr as Array<{ timestamp?: unknown } | null>) : [])
    .map((m) => (m && typeof m === 'object' ? m.timestamp : undefined))
    .filter((t): t is number => typeof t === 'number');
  const signedInAt = stamps.length > 0 ? Math.max(...stamps) : typeof claims.iat === 'number' ? claims.iat : undefined;
  return { userId: claims.sub, email: claims.email, name, provider, aal, ...(signedInAt === undefined ? {} : { signedInAt }) };
}

/** Read one cookie by name from a Node request's Cookie header, or null. */
export function readCookie(req: http.IncomingMessage, name: string): string | null {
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
export function readAccountToken(req: http.IncomingMessage): string | null {
  return readCookie(req, ACCOUNT_COOKIE_NAME);
}

/**
 * The authenticated account for a request, or null (missing/invalid token, or
 * a signed-out session). H12 (SPEED-SCALE-BUILD): with `db`, the session the
 * token names must still be open in auth.sessions — the same check the app and
 * MCP doors make — so signing out ends the cookie here too; a database error
 * refuses.
 */
export async function readAccount(
  req: http.IncomingMessage,
  env: EnvMap,
  db?: { query: <T>(sql: string, params?: unknown[]) => Promise<T[]> },
): Promise<Account | null> {
  const token = readAccountToken(req);
  if (!token) return null;
  const account = await verifyAccountToken(token, env);
  if (account === null || !db) return account;
  return (await accountSessionOpen(db, sessionIdOfToken(token))) ? account : null;
}
