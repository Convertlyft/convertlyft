import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { type EmailCategory, isEmailCategory } from './email-prefs';

/**
 * The unsubscribe link: how it is signed, and how we prove it works BEFORE
 * mailing anybody a briefing that contains it.
 *
 * Ported from `.archive/web/lib/unsubscribe-token.ts` unchanged in substance —
 * same value shape, same domain label, same secret — because the links already
 * in people's inboxes were signed by it and must keep verifying.
 *
 * An email client cannot send a cookie, so the link carries its own proof:
 * `${workspace_id}.${user_id}.${hmac-sha256 hex}`, signed with
 * CONVERTLYFT_SESSION_SECRET. It unsubscribes and nothing else — it reads no
 * data, grants no session, and cannot be exchanged for one — which is why a
 * long-lived link is acceptable here and would not be for anything that showed
 * the workspace's numbers.
 *
 * THE PREFLIGHT IS THE NEW PART, AND IT IS INSURANCE, NOT A REPAIR.
 *
 * The unsubscribe route is LIVE and has been throughout. Probed directly:
 * `/api/digest/unsubscribe` answers 400 to a tokenless GET with
 * `x-matched-path: /api/digest/unsubscribe` — a function that matched its own
 * path — while a genuinely absent path answers 404 with `x-matched-path: /404`.
 * Prod `digest_email_prefs` carries unsubscribes stamped minutes after recent
 * sends, so people have been using it. Nothing about this link is or was broken.
 *
 * What `assertUnsubscribeReachable` buys is the morning AFTER somebody changes a
 * rewrite rule, retires the app currently serving that path, or provisions a new
 * host with a different secret. A briefing whose unsubscribe link does not work
 * is a thing we must not send, and the failure would otherwise be invisible:
 * `status = 'sent'` means the provider accepted the request and nothing more.
 * So the send step probes first and refuses the whole batch on anything but a
 * 200 — a fail-closed guard against a break that has not happened.
 *
 * WHAT THE PROBE DOES AND DOES NOT PROVE. It signs a token with THIS host's
 * secret and expects 200, which establishes two things: the route is reachable
 * at that origin, and the verifier there accepts our signature — the second
 * being invisible to the cron's own `CONVERTLYFT_SESSION_SECRET` check, which
 * only knows whether a secret is set here, never whether it matches the one over
 * there. It does NOT establish that unsubscribing works. The probe is a GET,
 * which renders a confirmation page and touches no database; the write is the
 * POST behind it, and that opens a pool from `CONVERTLYFT_DB_PASSWORD`. A deploy
 * carrying the route but not that password would answer the probe 200 and fail
 * every real click. Reachability and signature, then — not the write path.
 *
 * A GET NEVER WRITES, which is also why the probe is safe to run before every
 * batch, and the pair it signs is the nil UUID, which is nobody.
 */

const GLOBAL_KEY = '__convertlyftUnsubscribeSecret__';
const g = globalThis as Record<string, unknown>;

function secret(): string {
  const fromEnv = process.env.CONVERTLYFT_SESSION_SECRET;
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  // Fine in dev and tests, where one process both signs and verifies. In
  // production the cron host signs and the web app verifies — two processes —
  // so the shared secret is mandatory, and the cron refuses to mail without it.
  if (!g[GLOBAL_KEY]) g[GLOBAL_KEY] = randomBytes(32).toString('hex');
  return g[GLOBAL_KEY] as string;
}

/**
 * The domain label (CVL-25 / M1). This token and the cvl_session cookie are
 * signed with the SAME secret, and this scheme's signed message used to be
 * `${workspaceId}.${userId}` — exactly what the cookie verifier reconstructed
 * when it split a three-part value on its last dot. One mailed unsubscribe link
 * therefore satisfied the session signature check for every recipient.
 * Labelling each scheme's input separates the message spaces for good.
 */
const UNSUBSCRIBE_DOMAIN = 'cvl.unsub.v1|';

function signature(workspaceId: string, userId: string): string {
  return createHmac('sha256', secret())
    .update(`${UNSUBSCRIBE_DOMAIN}${workspaceId}.${userId}`)
    .digest('hex');
}

/**
 * CVL-388 S22: a link that names its kind of email (`${ws}.${user}.${category}.${hmac}`), so it
 * stops that kind only. Its own label: a v1 signature can never be passed off as a v2 one.
 * staging/api/digest/unsubscribe.mjs keeps a byte-identical copy (pinned by
 * email-unsubscribe-category.test.ts).
 */
const CATEGORY_DOMAIN = 'cvl.unsub.v2|';

function categorySignature(workspaceId: string, userId: string, category: string): string {
  return createHmac('sha256', secret())
    .update(`${CATEGORY_DOMAIN}${workspaceId}.${userId}.${category}`)
    .digest('hex');
}

/** With a category: the per-kind link. Without: the old all-briefings link (still verified). */
export function signUnsubscribeToken(workspaceId: string, userId: string, category?: EmailCategory): string {
  if (category) return `${workspaceId}.${userId}.${category}.${categorySignature(workspaceId, userId, category)}`;
  return `${workspaceId}.${userId}.${signature(workspaceId, userId)}`;
}

const same = (given: string, expected: string): boolean => {
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
};

/** The (workspace, member, kind) the token names — kind null for an old link — or null if missing or tampered. */
export function verifyUnsubscribeToken(
  token: string | null | undefined,
): { workspaceId: string; userId: string; category: EmailCategory | null } | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length === 3) {
    const [workspaceId, userId, given] = parts as [string, string, string];
    if (!workspaceId || !userId || !same(given, signature(workspaceId, userId))) return null;
    return { workspaceId, userId, category: null };
  }
  if (parts.length === 4) {
    const [workspaceId, userId, category, given] = parts as [string, string, string, string];
    if (!workspaceId || !userId || !isEmailCategory(category)) return null;
    if (!same(given, categorySignature(workspaceId, userId, category))) return null;
    return { workspaceId, userId, category };
  }
  return null;
}

/** The path the deploy target serves the unsubscribe route on. One constant, so
 *  the preflight can never probe a different URL from the one it mails. */
export const UNSUBSCRIBE_PATH = '/api/digest/unsubscribe';

export function unsubscribeUrl(origin: string, workspaceId: string, userId: string, category?: EmailCategory): string {
  const token = encodeURIComponent(signUnsubscribeToken(workspaceId, userId, category));
  return `${origin.replace(/\/$/, '')}${UNSUBSCRIBE_PATH}?token=${token}`;
}

/** Nobody. Signing for the nil UUID pair means the probe names no real member,
 *  so even a route that ignored the GET/POST split could not unsubscribe a
 *  person who exists. */
const NOBODY = '00000000-0000-0000-0000-000000000000';

export interface UnsubscribeReachability {
  ok: boolean;
  /** Plain words, for a log a human reads at 06:05 when the mail stopped. */
  detail: string;
}

/**
 * Is the unsubscribe link we are about to mail actually going to work?
 *
 * `fetchImpl` is injectable so the tests exercise every branch without a
 * network — the same seam shape `getEmailProvider` uses.
 */
export async function assertUnsubscribeReachable(
  origin: string,
  fetchImpl: typeof fetch = fetch,
): Promise<UnsubscribeReachability> {
  const url = unsubscribeUrl(origin, NOBODY, NOBODY);
  let res: Response;
  try {
    res = await fetchImpl(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(10_000) }); // CVL-400
  } catch (cause) {
    return { ok: false, detail: `could not reach ${origin}${UNSUBSCRIBE_PATH}: ${String(cause)}` };
  }
  if (res.status === 200) return { ok: true, detail: `${origin}${UNSUBSCRIBE_PATH} answered 200` };
  if (res.status === 404 || res.status === 405) {
    return {
      ok: false,
      detail:
        `${origin}${UNSUBSCRIBE_PATH} answered ${res.status} — the unsubscribe route is not deployed at ` +
        `this origin, so every link in this batch would be dead`,
    };
  }
  if (res.status === 400) {
    return {
      ok: false,
      detail:
        `${origin}${UNSUBSCRIBE_PATH} answered 400 to a link THIS host signed — the web app and this ` +
        `cron do not share CONVERTLYFT_SESSION_SECRET, so nobody could unsubscribe from this batch`,
    };
  }
  return { ok: false, detail: `${origin}${UNSUBSCRIBE_PATH} answered ${res.status}` };
}
