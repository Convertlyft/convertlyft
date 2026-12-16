import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { GITHUB_TIMEOUT_MS } from './github-app-client.ts';
import type { EnvSource } from './connect-native.ts';
import { vendorUrl } from './vendor-endpoints.ts';

/**
 * CVL-15 seam 4 — the install handshake, and the two signatures that make it
 * safe.
 *
 * THE INSTALL FLOW. The owner is sent to GitHub, picks the repositories this
 * App may touch, and GitHub sends them back to our callback with an
 * `installation_id` and whatever `state` we started with. That callback is a
 * GET a browser follows, so the two things it must not be are: a way to bind
 * SOMEONE ELSE'S installation to this workspace, and a way to bind this
 * installation to someone else's workspace. Both are closed by signing the
 * state and checking it against the session.
 *
 * `state` CARRIES THE WORKSPACE AND IS SIGNED. Without a signature, an
 * attacker links their own installation, then hands the victim a callback URL
 * naming the victim's workspace and the attacker's installation — and every
 * pull request we open afterwards goes to the attacker's repository, signed by
 * our App, on the victim's behalf.
 *
 * IT ALSO EXPIRES. A signed state with no clock is a link that works forever
 * once it appears in a browser history, a chat log or a screenshot.
 *
 * AND IT NAMES THE ACCOUNT THAT STARTED IT (v2, 2026-10-10). v1 carried only
 * the workspace, so the install link was a bearer token for "bind whatever
 * installation comes back to workspace A". An owner of A could send the
 * github.com link to somebody else; their browser came back with an OAuth code
 * that really did hold THEIR installation, and it bound to A. The callback now
 * requires the `__Host-cvl_account` session and that it be this same account
 * (lib/github-routes.ts), so a forwarded link binds nothing.
 *
 * The nonce is random, so two states minted in the same millisecond differ. It
 * is NOT consumed: this service has no one-time-value store, and adding a
 * table for it is a migration. Replay is bounded instead — the state only works
 * for the account it names, inside the TTL, and the installation-ownership
 * check still has to pass with a fresh OAuth code GitHub issues once.
 */

/** v2: the domain moved with the format, so no v1 state can verify as v2. */
const STATE_DOMAIN = 'cvl.ghinstall.v2|';
/** Long enough to read a GitHub consent screen, short enough that a leaked
 *  URL is stale by the time anyone finds it. */
export const INSTALL_STATE_TTL_MS = 10 * 60_000;

function secret(env: EnvSource): string | null {
  // The old app signed install state with its session-cookie secret; this
  // service has no sessions, so it gets its own — CONNECT_STATE_SECRET.
  const value = env.CONNECT_STATE_SECRET;
  return value && value.length > 0 ? value : null;
}

function sign(message: string, key: string): string {
  return createHmac('sha256', key).update(`${STATE_DOMAIN}${message}`).digest('hex');
}

/** Constant-time, and length-checked first: `timingSafeEqual` THROWS on a
 *  length mismatch rather than returning false, which turns a forged value of
 *  the wrong size into a 500 instead of a refusal. */
function sameDigest(a: string, b: string): boolean {
  const given = Buffer.from(a, 'utf8');
  const expected = Buffer.from(b, 'utf8');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** `workspaceId.userId.nonce.issuedAt.digest` — ids are UUIDs, so no dots. */
export function createInstallState(
  workspaceId: string,
  userId: string,
  nowMs: number,
  env: EnvSource = process.env,
): string | null {
  const key = secret(env);
  if (!key) return null;
  const message = `${workspaceId}.${userId}.${randomBytes(8).toString('hex')}.${nowMs}`;
  return `${message}.${sign(message, key)}`;
}

export type InstallStateResult =
  | { ok: true; workspaceId: string; userId: string }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'unconfigured' };

export function verifyInstallState(
  state: string | null,
  nowMs: number,
  env: EnvSource = process.env,
): InstallStateResult {
  const key = secret(env);
  if (!key) return { ok: false, reason: 'unconfigured' };
  if (!state) return { ok: false, reason: 'malformed' };
  const parts = state.split('.');
  if (parts.length !== 5) return { ok: false, reason: 'malformed' };
  const [workspaceId, userId, nonce, issuedAt, digest] = parts as [string, string, string, string, string];
  const issued = Number(issuedAt);
  if (!workspaceId || !userId || !/^[0-9a-f]{16}$/.test(nonce) || !Number.isFinite(issued)) {
    return { ok: false, reason: 'malformed' };
  }
  if (!sameDigest(digest, sign(`${workspaceId}.${userId}.${nonce}.${issuedAt}`, key))) {
    return { ok: false, reason: 'bad_signature' };
  }
  // Signature FIRST, clock second: an unsigned value has no trustworthy
  // timestamp to judge, and refusing it as "expired" would tell a forger their
  // signature was fine.
  if (nowMs - issued > INSTALL_STATE_TTL_MS || issued > nowMs + 60_000) {
    return { ok: false, reason: 'expired' };
  }
  return { ok: true, workspaceId, userId };
}

/**
 * Where to send the owner. GitHub's own installation page for our App — we
 * never ask for a repository list, and we never see one: the person picks the
 * repositories on GitHub's screen, in their own account, and can change or
 * revoke that selection there afterwards without us.
 */
export function installUrl(state: string, env: EnvSource = process.env): string | null {
  const slug = env.CONVERTLYFT_GITHUB_APP_SLUG;
  if (!slug) return null;
  // Built from the one config file, like every other vendor URL in this tree
  // — 94-contract-canary refuses a host typed into a module, and correctly.
  return `${vendorUrl('github_web', `/apps/${encodeURIComponent(slug)}/installations/new`)}?state=${encodeURIComponent(state)}`;
}

/**
 * GitHub signs every webhook body with the secret set on the App
 * (`X-Hub-Signature-256: sha256=<hex>`). Verified over the RAW body — a
 * re-serialized object is a different byte string and would fail, or worse,
 * would let a body that parses one way be signed as another.
 *
 * Unconfigured answers FALSE, not true: a webhook endpoint that accepts
 * unsigned payloads when a variable is missing is an open door that looks
 * closed. `installation.deleted` disconnects a customer's integration, so an
 * unauthenticated caller must never reach it.
 */
export function verifyWebhookSignature(
  rawBody: string,
  header: string | null,
  env: EnvSource = process.env,
): boolean {
  const key = env.CONVERTLYFT_GITHUB_WEBHOOK_SECRET;
  if (!key || !header) return false;
  const expected = `sha256=${createHmac('sha256', key).update(rawBody, 'utf8').digest('hex')}`;
  return sameDigest(header, expected);
}

/**
 * CVL-15 — DOES THIS PERSON ACTUALLY HOLD THIS INSTALLATION?
 *
 * THE HOLE THIS CLOSES. Round one's callback checked only that the `state` was
 * ours and that the caller owned the workspace it named. Nothing tied the
 * `installation_id` in the query string to the person in the browser. So an
 * attacker could sign up, start a legitimate install for their OWN workspace,
 * and then re-open the callback with somebody else's installation id and their
 * own valid state. The row would bind, and from that moment `vaultCredentials`
 * would mint a token from OUR App key for a stranger's installation and hand
 * back `contents:write` on their repositories. A found or guessed integer was
 * the whole of the attack.
 *
 * The fix is GitHub's own answer: with "Request user authorization (OAuth)
 * during installation" enabled, the install redirect also carries a
 * user-to-server `code`. Exchanged, it yields a token that acts AS THE PERSON,
 * and `GET /user/installations` then lists only the installations that person
 * can actually see. An id they do not hold is simply not in the list.
 *
 * FAILS CLOSED, always. No code, no client credentials, a refused exchange, an
 * unreadable list — every one of them answers false and the row is not bound.
 * A verification that waves things through when it cannot run is not a
 * verification.
 */
export type InstallationOwnership =
  | { ok: true }
  | { ok: false; reason: 'unconfigured' | 'no_code' | 'exchange_failed' | 'not_yours' };

export async function verifyInstallationOwnership(
  code: string | null,
  installationId: string,
  opts: { fetchImpl?: typeof fetch; env?: EnvSource } = {},
): Promise<InstallationOwnership> {
  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const clientId = env.CONVERTLYFT_GITHUB_CLIENT_ID;
  const clientSecret = env.CONVERTLYFT_GITHUB_CLIENT_SECRET;
  if (!clientId || !clientSecret) return { ok: false, reason: 'unconfigured' };
  if (!code) return { ok: false, reason: 'no_code' };

  let accessToken: string;
  try {
    const exchanged = await fetchImpl(vendorUrl('github_web', '/login/oauth/access_token'), {
      method: 'POST',
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      headers: { Accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
    });
    if (!exchanged.ok) return { ok: false, reason: 'exchange_failed' };
    const body = (await exchanged.json()) as { access_token?: unknown };
    if (typeof body.access_token !== 'string' || body.access_token === '') {
      // GitHub answers 200 with `{error: 'bad_verification_code'}` for a code
      // that is spent or forged — a status check alone would pass it.
      return { ok: false, reason: 'exchange_failed' };
    }
    accessToken = body.access_token;
  } catch {
    return { ok: false, reason: 'exchange_failed' };
  }

  try {
    const listed = await fetchImpl(vendorUrl('github', '/user/installations?per_page=100'), {
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!listed.ok) return { ok: false, reason: 'exchange_failed' };
    const body = (await listed.json()) as { installations?: Array<{ id?: unknown }> };
    const held = (body.installations ?? []).map((i) => String(i?.id));
    return held.includes(installationId) ? { ok: true } : { ok: false, reason: 'not_yours' };
  } catch {
    return { ok: false, reason: 'exchange_failed' };
  }
}
