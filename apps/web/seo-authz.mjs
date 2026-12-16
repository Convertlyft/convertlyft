// IDENTITY AND THE ROLE GATE FOR THE SEO SERVICE (8789).
//
// WHY THIS FILE EXISTS AT ALL. Until Phase 2 closed the gate, `POST /seo/action`
// was authorized by `X-Owner-Token` and nothing else — a shared secret compared
// with a plain `!==`, with `ws` taken from the caller's own JSON body
// (`docs/design/AUTHZ-INVENTORY.md` §2). Eight of the twelve actions behind it
// spend real money at DataForSEO. `docs/DESIGN.md` §7.2 says the secret is
// "deleted, not merely bypassed", so the surface needed a real check before the
// secret could go, and a real check needs an identity this process did not have.
//
// THIS IS THE FOURTH COPY OF THE SAME VERIFIER, AND THAT IS A COST, NOT A STYLE.
// The others are `.archive/web/lib/account.ts`, `staging/api/_lib/account.mjs`
// and `apps/connect-server/lib/account.ts`. If something here looks wrong it is
// wrong in FOUR places at once and must be fixed in all four, deliberately —
// never diverged here.
//
// WHY A COPY RATHER THAN AN IMPORT — measured, not assumed. `scripts/build-
// staging.mjs:126-142` vendors the SEO service by COPYING the `.mjs` files
// verbatim into `staging/vendor/web/`; it rewrites no imports. connect-server is
// esbuild-bundled into `staging/vendor/connect/` under a different layout, so a
// relative import of `../connect-server/lib/account.ts` resolves in dev and is a
// dead path after the copy. The two alternatives were worse: teaching the build
// to rewrite one import is a second spelling of the same module (`docs/
// mistakes.md` — the esbuild ELF entry is exactly that class of bug), and having
// the staging wrapper vouch for identity in a header it sets would be trusting a
// header on a service that also binds 127.0.0.1:8789 in dev, where any process on
// the machine can set it. A self-contained verifier is the only option with no
// second spelling and no header to forge.
//
// WHAT THIS IS NOT. It is not `assertSameOrigin`, which fails OPEN when both
// headers are absent and is CSRF protection, not authorization (§11).

import { createHmac, createPublicKey, timingSafeEqual, verify as verifySignature } from 'node:crypto';
import { qaWriteRefusal } from './qa-write-guard.mjs';

export const ACCOUNT_COOKIE_NAME = '__Host-cvl_account';

/** A `kid` we have never seen means the project rotated its signing key — but
 *  it is also what a forged header carries, and that must not buy an outbound
 *  fetch per request. One refetch a minute serves the rotation and caps the
 *  forgery. */
const JWKS_REFETCH_MS = 60_000;

const jwksCache = new Map();
let jwksFetchedAt = 0;
let jwksInflight = null;

/** The public key the Supabase project publishes under this `kid`, or null.
 *  Keyed by `${baseUrl}\n${kid}` so two servers pointed at different projects
 *  cannot verify each other's tokens through a shared cache. */
async function projectPublicKey(kid, env) {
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
        const { keys } = await res.json();
        for (const jwk of keys ?? []) {
          if (typeof jwk.kid !== 'string') continue;
          jwksCache.set(`${baseUrl}\n${jwk.kid}`, createPublicKey({ key: jwk, format: 'jwk' }));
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
export function resetProjectKeysForTesting() {
  jwksCache.clear();
  jwksFetchedAt = 0;
  jwksInflight = null;
}

/**
 * Verify an access token: signature + exp; extract sub/email.
 * Returns { userId, email, name, provider } or null.
 *
 * TWO SIGNING SCHEMES, because the tokens come from two places:
 *  - ES256/RS256 with a `kid`, which is what SUPABASE ISSUES today. The project
 *    publishes the public half at /auth/v1/.well-known/jwks.json (this was the
 *    production outage of 2026-08-13: an HS256-only verifier rejected every
 *    Supabase-signed cookie).
 *  - HS256 against SUPABASE_JWT_SECRET (legacy project signing keys). Unset
 *    secret is a REFUSAL, never a fallback.
 */
export async function verifyAccountToken(token, env) {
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
  if (typeof claims.exp !== 'number' || claims.exp <= Math.floor(Date.now() / 1000)) return null;

  const meta = claims.user_metadata ?? {};
  const appMeta = claims.app_metadata ?? {};
  const name =
    typeof meta.full_name === 'string' ? meta.full_name : typeof meta.name === 'string' ? meta.name : null;
  const provider = typeof appMeta.provider === 'string' ? appMeta.provider : null;
  return { userId: claims.sub, email: claims.email, name, provider };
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

/**
 * CVL-854: is the session this token names still open? The same check and the
 * same read as packages/db/src/account-session.ts `accountSessionOpen` (which this
 * plain .mjs cannot import) and staging/api/_lib/account.mjs: signing out deletes
 * the auth.sessions row, and a copied token used to work here until expiry. No
 * session claim keeps the signature check alone; a read that cannot answer
 * refuses (fail closed). ponytail: an open answer is cached 30 s per instance,
 * under the same global key as the other copies.
 */
const SESSION_OPEN_MS = 30_000;
const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function sessionOpen(token, pool) {
  let sid;
  try {
    sid = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')).session_id;
  } catch {
    return true;
  }
  if (typeof sid !== 'string' || !SESSION_UUID.test(sid)) return true;
  const seen = (globalThis.__cvlAccountSessionsOpen__ ??= new Map());
  const at = seen.get(sid);
  if (at !== undefined && Date.now() - at < SESSION_OPEN_MS) return true;
  let open;
  try {
    open = (await pool.query('select 1 from auth.sessions where id = $1::uuid', [sid])).rows.length > 0;
  } catch {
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

/** The authenticated account for a request, or null (missing/invalid token, or,
 *  with `pool`, a signed-out session). */
export async function readAccount(req, env, pool) {
  const token = readCookie(req, ACCOUNT_COOKIE_NAME);
  if (!token) return null;
  const account = await verifyAccountToken(token, env);
  if (account === null || !pool) return account;
  return (await sessionOpen(token, pool)) ? account : null;
}

/**
 * THE ROLE GATE — `(user, workspace) -> role`, refusing 401 unauthenticated,
 * 403 non-member, 403 member-when-owner-required.
 *
 * SEMANTICALLY IDENTICAL to `apps/connect-server/lib/authz.ts` `createRequireRole`
 * and to `.archive/web/lib/auth.ts:68` `authorizeWorkspace`, deliberately and to
 * the letter, including the three refusal sentences. The point of matching them
 * is that the three layers CANNOT disagree about who may write to a workspace.
 *
 * The membership read is `packages/db`'s `getMembershipRole` query verbatim —
 * `user_id` is nullable since migration 0007, and a legacy email-only row binds
 * no account and therefore grants nothing, which `where user_id = $2` inherits.
 * A role that is neither 'owner' nor 'member' reads as no membership at all;
 * `workspace_members.role` has no CHECK constraint (§5), so that is a real case.
 *
 * `pool` is anything with `query(sql, params)` — pg.Pool in prod, a stub in tests.
 */
export function createRequireRole({ pool, env }) {
  return async (req, workspaceId, required) => {
    const account = await readAccount(req, env, pool);
    if (!account) {
      return { ok: false, status: 401, error: 'authentication required' };
    }
    // TEAM-INVITES S2: role AND rights, removed seats excluded — the same read
    // and the same decision as packages/db `getMembership` + `refusal`, which
    // this plain .mjs service cannot import.
    const { rows } = await pool.query(
      'SELECT role, rights FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND removed_at IS NULL',
      [workspaceId, account.userId],
    );
    const raw = rows[0]?.role;
    const role = raw === 'owner' || raw === 'admin' || raw === 'member' ? raw : null;
    if (!role) {
      return { ok: false, status: 403, error: 'not a member of this workspace' };
    }
    const rights = Array.isArray(rows[0]?.rights) ? rows[0].rights : [];
    if (required === 'owner' && role !== 'owner') {
      return { ok: false, status: 403, error: 'workspace owner role required' };
    }
    if (required !== 'owner' && required !== 'member' && role !== 'owner' && !rights.includes(required)) {
      return { ok: false, status: 403, error: `the ${required} right is required` };
    }
    // Admin A7 (R16): a soft-suspended account reads only; a locked one, nothing.
    const suspension = await pool.query('SELECT cvl_account_suspension($1) AS kind', [workspaceId]);
    const kind = suspension.rows?.[0]?.kind;
    if (kind === 'lock') return { ok: false, status: 403, error: 'account_locked' };
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (kind === 'soft' && !read) return { ok: false, status: 403, error: 'account_suspended' };
    // [removed when published: a note that named a real site or a private business detail]
    const qa = read ? null : qaWriteRefusal(account.email, workspaceId);
    if (qa) return { ok: false, status: 403, error: qa };
    return { ok: true, workspaceId, account, role };
  };
}
