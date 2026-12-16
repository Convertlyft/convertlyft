/**
 * WHO IS PRESSING ALLOW — and the one place on this server that reads a cookie.
 *
 * `principal.ts` states, as a security property rather than a simplification:
 * "THERE IS NO CODE PATH IN THIS PROCESS THAT READS A COOKIE." That claim is
 * about the DATA DOOR and it is still exactly true — nothing in this file can
 * produce a `ResolvedPrincipal`, nothing here is reachable from `/mcp` or from
 * the REST allowlist, and `resolvePrincipal` still has no cookie arm to reach.
 * The property, restated precisely now that a second door exists:
 *
 *   A BROWSER SESSION CAN NEVER READ A WORKSPACE'S DATA ON THIS SERVER.
 *   It can do exactly one thing: say who is consenting, on a screen that
 *   returns no data and answers an authorization code, not an answer.
 *
 * That is the narrowest possible widening, and it is unavoidable: a consent
 * screen has to know whose consent it is, and the only thing in this product
 * that knows who is in front of a browser is the account cookie.
 *
 * THE VERIFIER IS IMPORTED, NEVER RE-IMPLEMENTED. `apps/connect-server/lib/
 * account.ts` carries the JWT verification — the closed `alg` set, the
 * fail-closed HS256 arm, the ieee-p1363 handling for ES256, the JWKS fetch and
 * its cache, the `exp` check. Its own header counts FOUR existing copies of
 * that code and says: "If something here looks wrong it is wrong in four places
 * at once and should be fixed in all four, deliberately — never diverged here."
 * A fifth copy in this file would be the exact mistake that comment exists to
 * prevent, so this file has none. It reads the cookie header off a Web Request
 * — eight lines, no crypto — and hands the value to that function.
 *
 * The import is `import type`-clean at runtime in one direction only:
 * `account.ts` imports `node:http` and `./config.ts` as TYPES, so pulling it in
 * here drags no Node server and no credentials file with it.
 *
 * COOKIE SCOPE IS A DEPLOYMENT FACT, NOT A CODE FACT, and it is the one thing
 * about this door that does not work by itself in production. The cookie is set
 * `Path=/; HttpOnly; SameSite=Lax; Secure` with NO `Domain` attribute
 * (`.archive/web/lib/account.ts:154`), which makes it HOST-ONLY. On one host —
 * every local port on 127.0.0.1, and any deployment where the app and this
 * server share a hostname — it arrives. Split across `convertlyft.example` and
 * `mcp.convertlyft.example` it does not, and `/oauth/authorize` would send a
 * signed-in owner to sign in again, forever. Fixing that is one attribute on a
 * file this lane does not own; it is written up in the report rather than
 * changed here.
 */
import { verifyAccountToken, ACCOUNT_COOKIE_NAME } from '../../../connect-server/lib/account.ts';
import { accountSessionOpen, sessionIdOfToken } from '../../../../packages/db/src/account-session';
import type { PgDriver } from '../../../../packages/db/src/driver';

export { ACCOUNT_COOKIE_NAME };

export interface OauthAccount {
  userId: string;
  email: string;
  /** H7: 'aal2' once this sign-in passed the second factor. */
  aal?: string | null;
  /** H3: epoch seconds of the sign-in behind the cookie; minting needs one from
   *  the last 15 minutes (packages/db account-session.ts signedInRecently). */
  signedInAt?: number;
}

/** Whoever is signed in, or null. A function rather than a constant so a test
 *  can hand in an account without a Supabase project to verify against — and
 *  so the production wiring stays one line in `server.ts`. */
export type OauthAccountReader = (req: Request) => Promise<OauthAccount | null>;

/** One cookie off a Web Request's `Cookie` header. `readCookie` in
 *  `account.ts` does this for a `node:http` request; this server speaks Web
 *  Request, and eight lines of string splitting is not the duplication that
 *  file's header is about — the crypto is, and none of it is here. */
export function cookieFrom(req: Request, name: string): string | null {
  const header = req.headers.get('cookie');
  if (header === null) return null;
  for (const pair of header.split(';')) {
    const trimmed = pair.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) !== name) continue;
    const value = trimmed.slice(eq + 1);
    return value.length > 0 ? value : null;
  }
  return null;
}

/**
 * The production reader: the `__Host-cvl_account` cookie, verified by the same
 * function every other door in this product verifies it with. With `db`, a
 * token whose Supabase session is gone (signed out) is nobody (audit
 * 2026-10-10); without one, the signature check alone, as before.
 */
export function accountReader(env: Record<string, string | undefined>, db?: PgDriver): OauthAccountReader {
  return async (req: Request): Promise<OauthAccount | null> => {
    const token = cookieFrom(req, ACCOUNT_COOKIE_NAME);
    if (token === null) return null;
    const account = await verifyAccountToken(token, env);
    if (account === null) return null;
    if (db && !(await accountSessionOpen(db, sessionIdOfToken(token)))) return null;
    return {
      userId: account.userId,
      email: account.email,
      aal: account.aal ?? null,
      ...(account.signedInAt === undefined ? {} : { signedInAt: account.signedInAt }),
    };
  };
}
