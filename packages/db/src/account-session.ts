import type { PgDriver } from './driver';

/**
 * IS THE SIGN-IN THIS TOKEN CAME FROM STILL OPEN? (security audit 2026-10-10)
 *
 * The account cookie is a Supabase access token, checked by signature and
 * expiry with no round trip. Signing out deletes the session at GoTrue, but a
 * copy of the token kept working until it expired (an hour). Supabase writes
 * the session's id into the token (`session_id`) and keeps the row in
 * auth.sessions while it is open, so the verifiers ask for that row.
 *
 * An open answer is remembered for OPEN_FOR_MS so most requests cost no query.
 * ponytail: a per-instance cache, so a signed-out token lives up to 30 s more
 * on a warm instance; drop the cache if that window ever matters.
 */
/** H3 (SPEED-SCALE-BUILD): how recent a sign-in must be to mint an API token. */
export const RECENT_SIGN_IN_SECONDS = 15 * 60;

/** Whether this account signed in within the last 15 minutes. One rule for
 *  every door that mints a credential: POST /api/tokens, device approval and
 *  the OAuth consent screen. */
export function signedInRecently(account: { signedInAt?: number | null }, now = Math.floor(Date.now() / 1000)): boolean {
  return typeof account.signedInAt === 'number' && now - account.signedInAt <= RECENT_SIGN_IN_SECONDS;
}

const OPEN_FOR_MS = 30_000;
const CACHE_MAX = 10_000;
const CACHE_KEY = '__cvlAccountSessionsOpen__';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cache(): Map<string, number> {
  const g = globalThis as Record<string, unknown>;
  return (g[CACHE_KEY] ??= new Map<string, number>()) as Map<string, number>;
}

export function forgetAccountSessionsForTesting(): void {
  cache().clear();
}

/** The `session_id` claim of a token already verified by signature, or null. */
export function sessionIdOfToken(token: string): string | null {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { session_id?: unknown };
    return typeof claims.session_id === 'string' && UUID_RE.test(claims.session_id) ? claims.session_id : null;
  } catch {
    return null;
  }
}

/**
 * False when the session the token names is gone (signed out, revoked).
 * A token with no session claim (minted by the local provider) is true: there
 * is nothing to look up.
 *
 * H12 (SPEED-SCALE-BUILD): a database that cannot answer is FALSE — fail
 * closed. Failing open let a signed-out (or stolen, then revoked) token in for
 * as long as the database was unreachable. A session answered open in the last
 * OPEN_FOR_MS still passes from the cache, so a short blip does not sign out
 * everyone who was just active.
 */
export async function accountSessionOpen(db: Pick<PgDriver, 'query'>, sessionId: string | null, now: number = Date.now()): Promise<boolean> {
  if (sessionId === null) return true;
  const seen = cache().get(sessionId);
  if (seen !== undefined && now - seen < OPEN_FOR_MS) return true;
  let open: boolean;
  try {
    open = (await db.query('select 1 from auth.sessions where id = $1::uuid', [sessionId])).length > 0;
  } catch {
    return false;
  }
  const c = cache();
  if (!open) {
    c.delete(sessionId);
    return false;
  }
  if (c.size >= CACHE_MAX) c.clear();
  c.set(sessionId, now);
  return true;
}
