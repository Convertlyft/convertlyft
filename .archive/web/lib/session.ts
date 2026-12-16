import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Signed session cookie (cvl_session) binding the browser to one workspace.
 * Value: `${workspace_id}.${hmac-sha256 hex}`. Signed with
 * CONVERTLYFT_SESSION_SECRET; when unset, a random per-boot secret is used —
 * acceptable for the S1 tracer bullet (sessions invalidate on restart).
 */
export const SESSION_COOKIE_NAME = 'cvl_session';

// Pinned on globalThis: Next dev (and multi-bundle serverless) instantiate
// modules per route graph — a module-scope secret would differ between the
// route that signs the cookie and the one that verifies it. Same reason the
// event bus is globalThis-pinned. Multi-instance deployments must still set
// CONVERTLYFT_SESSION_SECRET (instances never share memory).
const GLOBAL_KEY = '__convertlyftSessionSecret__';
const g = globalThis as Record<string, unknown>;

function getSecret(): string {
  const fromEnv = process.env.CONVERTLYFT_SESSION_SECRET;
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  if (!g[GLOBAL_KEY]) g[GLOBAL_KEY] = randomBytes(32).toString('hex');
  return g[GLOBAL_KEY] as string;
}

/**
 * The domain label (CVL-25 / M1). CONVERTLYFT_SESSION_SECRET signs two
 * different things — this cookie and the digest unsubscribe token — and the
 * unsubscribe token's signed message was `${wsId}.${userId}`, byte-identical
 * to what this function was handed when `verifySessionValue` split a
 * three-part token on its LAST dot. A token mailed to every subscriber
 * therefore passed the session signature check. Prefixing each scheme's HMAC
 * input with its own label makes the two message spaces disjoint whatever the
 * payloads are; the label is versioned so a future change to the payload shape
 * cannot silently re-open the overlap.
 */
const SESSION_DOMAIN = 'cvl.session.v1|';

function signatureFor(workspaceId: string): string {
  return createHmac('sha256', getSecret()).update(`${SESSION_DOMAIN}${workspaceId}`).digest('hex');
}

export function createSessionValue(workspaceId: string): string {
  return `${workspaceId}.${signatureFor(workspaceId)}`;
}

/** Returns the authenticated workspace_id, or null if missing/tampered. */
export function verifySessionValue(value: string | null | undefined): string | null {
  if (!value) return null;
  // A session value is EXACTLY `id.signature`. Anything with a second dot is
  // some other scheme's token being offered as this one — belt to the domain
  // label's braces, and it stops a non-uuid id reaching a `uuid` column, which
  // is what turned a 401 into a driver error.
  const dot = value.indexOf('.');
  if (dot <= 0 || value.indexOf('.', dot + 1) !== -1) return null;
  const workspaceId = value.slice(0, dot);
  const given = Buffer.from(value.slice(dot + 1), 'utf8');
  const expected = Buffer.from(signatureFor(workspaceId), 'utf8');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return workspaceId;
}

export function sessionCookieHeader(workspaceId: string): string {
  // SameSite=None + Secure: the ingest endpoint is cross-site by design
  // (tracker on customer domains), and internal-traffic detection needs this
  // cookie to ride along on those posts. Acceptable ONLY because every
  // cookie-authenticated endpoint is currently read-only (GET) — any future
  // state-changing cookie-auth endpoint must re-evaluate CSRF before
  // keeping SameSite=None.
  return [
    `${SESSION_COOKIE_NAME}=${createSessionValue(workspaceId)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=None',
    'Secure',
  ].join('; ');
}

/** Expire the session cookie — attributes must mirror sessionCookieHeader. */
export function clearSessionCookieHeader(): string {
  return [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=None',
    'Secure',
    'Max-Age=0',
  ].join('; ');
}

/** Extract and verify the session cookie from a request's Cookie header. */
export function readSessionWorkspaceId(req: Request): string | null {
  const header = req.headers.get('cookie');
  if (!header) return null;
  for (const pair of header.split(';')) {
    const [name, ...rest] = pair.trim().split('=');
    if (name === SESSION_COOKIE_NAME) {
      return verifySessionValue(rest.join('='));
    }
  }
  return null;
}
