/**
 * THE REFUSAL HARNESS — shared by every authorization suite in this service.
 *
 * Phase 2 (docs/DESIGN.md §7, docs/design/AUTHZ-INVENTORY.md §9) needs three
 * cases for every mutating route: a non-member is refused, a member is refused,
 * an owner succeeds. Before this file the vocabulary did not exist anywhere in
 * `apps/connect-server/tests/` — 33 assertions of 401 and every one of them the
 * shared secret, which is now deleted. The only prior art in the repo is
 * `ownerCookie()` /
 * `memberCookie()` at `staging/tests/wrappers.test.mjs:59,67`, and this is that
 * approach with the two things those fixtures did not need: a REAL
 * `workspace_members` row behind each cookie, and a stranger who has none.
 *
 * NO `Origin` HEADER IS EVER SENT. `assertSameOrigin` fails OPEN (both headers
 * absent -> allow, `.archive/web/lib/same-origin.ts:1-27`), so it cannot
 * interfere — and, more importantly, it must never be mistaken for the role
 * check. A 403 produced here is a membership refusal or it is nothing.
 *
 * The cookie is an HS256 `__Host-cvl_account` JWT, which is one of the two schemes
 * `lib/account.ts` verifies. HS256 is chosen because a test can mint one with
 * `node:crypto` alone; the ES256/RS256 path needs the project's JWKS and is
 * exercised where that path is (staging).
 */

import { createHmac, randomUUID } from 'node:crypto';
import type { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { MemberRole } from '../../../packages/db/src/members.ts';

/** Never a real secret — the suites inject it as SUPABASE_JWT_SECRET. */
export const JWT_SECRET = 'test-jwt-secret';

/**
 * What every authz suite hands `createConnectServer`.
 *
 * `CONNECT_OWNER_TOKEN` USED TO BE HERE. While the rollout was in flight both
 * checks applied together, so the fixtures had to carry the shared secret to
 * reach the role check at all. The secret is deleted (`docs/DESIGN.md` §7.2),
 * and its absence from this map is load-bearing: every 403 these suites assert
 * is now reached with no credential in front of it but the cookie.
 */
export const AUTHZ_ENV: Record<string, string> = {
  SUPABASE_JWT_SECRET: JWT_SECRET,
  PREVIEW_BASE_URL: 'http://localhost:3000',
};

const b64 = (obj: unknown): string => Buffer.from(JSON.stringify(obj)).toString('base64url');

/** A signed access token in the shape Supabase GoTrue issues. */
export function hs256Token(claims: Record<string, unknown>, secret: string = JWT_SECRET): string {
  const header = b64({ alg: 'HS256', typ: 'JWT' });
  const payload = b64(claims);
  const sig = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

const now = (): number => Math.floor(Date.now() / 1000);

/** The `__Host-cvl_account` cookie header value for an account. */
export function accountCookie(
  userId: string,
  email: string,
  over: Record<string, unknown> = {},
): string {
  return `__Host-cvl_account=${hs256Token({
    aud: 'authenticated',
    sub: userId,
    email,
    exp: now() + 3600,
    app_metadata: { provider: 'google' },
    // H7: a fixture identity has passed the second factor unless a test says otherwise.
    aal: 'aal2',
    ...over,
  })}`;
}

export interface Principal {
  userId: string;
  email: string;
  /** Ready to hand straight to `fetch` as the `cookie` header. */
  cookie: string;
}

/**
 * A real account: an `auth.users` row (the FK `workspace_members.user_id`
 * points at) plus the cookie that proves it. Holds NO membership yet — that is
 * `grant()`, and a principal with no grant is the non-member case.
 */
export async function seedPrincipal(db: ConvertlyftDb, email: string): Promise<Principal> {
  const userId = randomUUID();
  await db.createAuthUser(userId, email, null);
  return { userId, email, cookie: accountCookie(userId, email) };
}

/** Bind a principal to a workspace with a role. */
export async function grant(
  db: ConvertlyftDb,
  workspaceId: string,
  principal: Principal,
  role: MemberRole,
): Promise<void> {
  await db.addMembership(workspaceId, principal.userId, role);
}

/**
 * Request headers. `principal` omitted = no credential at all, which is the 401
 * case. NO `Origin` — see the file header.
 */
export function as(principal?: Principal): Record<string, string> {
  return {
    'content-type': 'application/json',
    // CVL-770 S24 (Rev 2 M5): what every browser sends from the app itself; the cross-site tests override it.
    'sec-fetch-site': 'same-origin',
    ...(principal ? { cookie: principal.cookie } : {}),
  };
}

/**
 * The same thing as `as()`, kept because `send(anonymous)` says at the call site
 * what `send(as())` only implies.
 *
 * THEY USED TO BE DIFFERENT, and the difference is worth recording: `as()` sent
 * the shared `X-Owner-Token` and no cookie — "holds the secret, is nobody" —
 * while `anonymous` sent neither. Two distinct 401s. With the secret deleted
 * there is one 401 left, and both spellings produce it.
 */
export const anonymous: Record<string, string> = { 'content-type': 'application/json' };

/**
 * CVL-388 S16: a funnel can only name events the site has sent us, so a fixture that saves one first
 * makes the site have sent these (one event each).
 */
export async function seedSentKeys(
  db: { findOrCreateVisitor(ws: string, anon: string): Promise<string> },
  driver: { query(sql: string, params?: unknown[]): Promise<unknown> },
  ws: string,
  keys: string[] = ['pageview', 'contact_click'],
): Promise<void> {
  const visitor = await db.findOrCreateVisitor(ws, 'sent-keys-seed');
  for (const key of keys) {
    await driver.query(
      `insert into events_v2 (id, workspace_id, event_id, event_key, visitor_id, session_id, path,
         occurred_at, received_at, channel_type, device_type, country, properties, is_internal)
       values (gen_random_uuid(), $1, gen_random_uuid(), $2, $3, 's1', '/', now(), now(), 'direct', 'desktop', 'AE', '{}'::jsonb, false)`,
      [ws, key, visitor],
    );
  }
}
