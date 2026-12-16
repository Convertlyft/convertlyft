import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * CVL-76 / T1 — the token in an unsubscribe link.
 *
 * An email client cannot send a cookie, so the link has to carry its own
 * proof. Value: `${workspace_id}.${user_id}.${hmac-sha256 hex}`, signed with
 * CONVERTLYFT_SESSION_SECRET — the same secret lib/session.ts signs the
 * workspace cookie with, so there is one secret to provision rather than two.
 *
 * IT UNSUBSCRIBES AND NOTHING ELSE. The token names exactly one member of
 * exactly one workspace and the route it unlocks writes exactly one row. It
 * reads no data, grants no session, and cannot be exchanged for one — which is
 * why a long-lived, non-expiring link is acceptable here and would not be for
 * anything that showed the workspace's numbers.
 *
 * THE CRON MUST SHARE THE SECRET. Signing falls back to a random per-boot
 * value when the env var is unset (identical to session.ts, and fine in dev
 * and tests where one process both signs and verifies). In production the cron
 * host signs the link and the web app verifies it — two processes — so
 * CONVERTLYFT_SESSION_SECRET must be set on both or every unsubscribe link
 * mailed out is dead on arrival.
 */

const GLOBAL_KEY = '__convertlyftUnsubscribeSecret__';
const g = globalThis as Record<string, unknown>;

function secret(): string {
  const fromEnv = process.env.CONVERTLYFT_SESSION_SECRET;
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  if (!g[GLOBAL_KEY]) g[GLOBAL_KEY] = randomBytes(32).toString('hex');
  return g[GLOBAL_KEY] as string;
}

/**
 * The domain label (CVL-25 / M1). This token and the cvl_session cookie are
 * signed with the SAME secret, and this scheme's signed message used to be
 * `${workspaceId}.${userId}` — exactly what the cookie verifier reconstructed
 * when it split a three-part value on its last dot. One mailed unsubscribe
 * link therefore satisfied the session signature check for every recipient.
 * Labelling each scheme's input separates the message spaces for good.
 */
const UNSUBSCRIBE_DOMAIN = 'cvl.unsub.v1|';

function signature(workspaceId: string, userId: string): string {
  return createHmac('sha256', secret())
    .update(`${UNSUBSCRIBE_DOMAIN}${workspaceId}.${userId}`)
    .digest('hex');
}

export function signUnsubscribeToken(workspaceId: string, userId: string): string {
  return `${workspaceId}.${userId}.${signature(workspaceId, userId)}`;
}

/** The (workspace, member) the token names, or null if missing or tampered. */
export function verifyUnsubscribeToken(
  token: string | null | undefined,
): { workspaceId: string; userId: string } | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [workspaceId, userId, given] = parts as [string, string, string];
  if (!workspaceId || !userId) return null;
  const expected = Buffer.from(signature(workspaceId, userId), 'utf8');
  const supplied = Buffer.from(given, 'utf8');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
  return { workspaceId, userId };
}
