/**
 * THE OAUTH DOOR — dispatch only.
 *
 * Everything under `/oauth/*`. Mounted by `server.ts` BEFORE the REST
 * allowlist, so an OAuth path can never fall through to a route table that
 * demands a bearer credential — the point of these endpoints is that the
 * caller has none yet.
 *
 * WHAT THIS FILE DOES NOT DO: it makes no authorization decision. The consent
 * screen and the code mint live in `authorize.ts`, the exchange in `token.ts`,
 * the registration policy in `clients.ts`. This is the same seam `transport.ts`
 * and `dispatch.ts` already have, and it is here for the same reason — a
 * dispatcher that also decides things is a file where a security check can hide
 * behind a routing condition.
 */
import type { PgDriver } from '../../../../packages/db/src/driver';
import { spendQuota, type QuotaSpend } from '../../../../packages/db/src/quota';
import { anonymousRedirectAllowed, validateRegistration, upsertClient } from './clients';
import { AUTHORIZE_PATH, REGISTER_PATH, TOKEN_PATH } from './metadata';
import type { OauthAccountReader } from './session';
import type { FetchLike } from './cimd';
import { mfaGate } from '../../../../packages/db/src/mfa';

export interface OauthDeps {
  db: PgDriver;
  /** Who is signed in, in THIS browser. Never consulted for a data request —
   *  see the header of `session.ts`. */
  readAccount: OauthAccountReader;
  /** Where a signed-out browser is sent to sign in and come back. */
  appOrigin: string;
  /** Signs the consent form so the authorization request cannot be edited
   *  between the screen and the press. */
  signingKey: Buffer;
  /** The MCP door's origin, when it is not this one (production: the
   *  authorization server is convertlyft.example, the door mcp.convertlyft.example). */
  resourceOrigin?: string;
  /** Fetches client metadata documents. Default: the SSRF-pinned fetch
   *  (cimd.ts); injected only by tests. */
  fetchClientMetadata?: FetchLike;
  /** H7: the platform owner, held to the second factor like a workspace owner. */
  ownerEmail?: string;
}

/** No-store on every OAuth response. RFC 6749 §5.1 requires it on the token
 *  response; applying it to all of them means no proxy can serve a second
 *  caller somebody else's consent screen or client id. */
export const NO_STORE = { 'cache-control': 'no-store', pragma: 'no-cache' } as const;

/** On every HTML page (consent, device approval, notices): never framed, so
 *  no other site can lay its page over the Allow / Approve button. */
export const NO_FRAME = { 'content-security-policy': "frame-ancestors 'none'", 'x-frame-options': 'DENY' } as const;

/** H7 (SPEED-SCALE-BUILD): a connection is a token, so an owner (or OWNER_EMAIL) granting one
 *  needs the second factor, exactly as for a personal token in Settings (packages/db mfa.ts). */
export function needsSecondFactor(deps: OauthDeps, account: { email: string; aal?: string | null }, role: string): boolean {
  return mfaGate({ aal: account.aal, role, email: account.email, required: 'api_access', method: 'POST', ownerEmail: deps.ownerEmail }) !== null;
}

/** What the person is told instead of a credential; the app's own sentence (two-step.js). */
export const SECOND_FACTOR_DETAIL =
  'Connecting an app to a site you own needs two-step sign-in first. Turn it on or confirm it in Settings, under Two-step sign-in, then start the connection again. Nothing has been granted.';

/** A connection is a token, so it needs the API access right, as every other
 *  door that mints one does (TEAM-INVITES §3.2). The app's own sentence
 *  (developer-tokens.js createFailure). */
export const NO_API_ACCESS_TITLE = 'Your seat cannot connect apps to this site';
export const NO_API_ACCESS_DETAIL =
  'Connecting an app creates a token, and your seat cannot create tokens in this workspace. The owner can, or can give you API access. Nothing has been granted.';

export function oauthJson(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...NO_STORE, ...extra } });
}

/**
 * Answer an `/oauth/*` request, or return null if this is not one.
 *
 * Null rather than a 404 so `server.ts` keeps ONE 404 — the one that points at
 * the capability manifest. A second not-found body here would be a second
 * description of what this server serves.
 */
export async function handleOauth(req: Request, deps: OauthDeps): Promise<Response | null> {
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method.toUpperCase();

  if (path === REGISTER_PATH) {
    if (method !== 'POST') {
      return oauthJson(405, { error: 'invalid_request', error_description: 'client registration is a POST' }, { allow: 'POST' });
    }
    return registerClient(req, deps.db);
  }

  if (path === AUTHORIZE_PATH) {
    // Lazy, and for the same reason `tools/ask.ts` loads its engine lazily:
    // `authorize.ts` imports this module for `OauthDeps` and `NO_STORE`, so a
    // static import here would close a cycle that ESM resolves by initialising
    // one of them half-built.
    const { authorizeGet, authorizePost } = await import('./authorize');
    if (method === 'GET') return authorizeGet(req, deps);
    if (method === 'POST') return authorizePost(req, deps);
    return oauthJson(
      405,
      { error: 'invalid_request', error_description: 'the authorization endpoint takes GET to show the screen and POST to answer it' },
      { allow: 'GET, POST' },
    );
  }

  // Agent Surface S16 — RFC 8628's verification_uri. `/oauth/device` is how
  // the production door reaches it (vercel.json rewrites `/app/device`);
  // `/app/device` is the same page on a single-host server.
  if (path === '/oauth/device' || path === '/app/device') {
    const { deviceGet, devicePost } = await import('./device');
    if (method === 'GET') return deviceGet(req, deps);
    if (method === 'POST') return devicePost(req, deps);
    return oauthJson(405, { error: 'invalid_request', error_description: 'the device page takes GET to show and POST to answer' }, { allow: 'GET, POST' });
  }

  if (path === TOKEN_PATH) {
    if (method !== 'POST') {
      return oauthJson(405, { error: 'invalid_request', error_description: 'the token endpoint is a POST' }, { allow: 'POST' });
    }
    const { tokenPost } = await import('./token');
    return tokenPost(req, deps.db);
  }

  return null;
}

/**
 * Registration limits. The derived client id stops a re-registering client
 * growing the table, but a caller varying the name still writes a row per
 * request, so the requests are counted (2026-10-10 report).
 * ponytail: per-IP + one global day cap; a flood from many addresses can use
 * up the global cap for a day — raise it or key it per /24 if that happens.
 */
export const REGISTER_PER_IP = { minute: 10, day: 100 } as const;
export const REGISTER_EVERYONE_DAY = 2000;
const REGISTER_COUNTER = 'public:oauth-register';

function registerSpends(ip: string): QuotaSpend[] {
  const everyone: QuotaSpend = { scope: 'everyone', bucket: 'day', limit: REGISTER_EVERYONE_DAY };
  if (ip === '') return [everyone];
  return [
    { scope: `ip:${ip}`, bucket: 'minute', limit: REGISTER_PER_IP.minute },
    { scope: `ip:${ip}`, bucket: 'day', limit: REGISTER_PER_IP.day },
    everyone,
  ];
}

export function callerIp(req: Request): string {
  // Vercel's own x-real-ip (it overwrites what the client sent); never the forgeable X-Forwarded-For.
  return (req.headers.get('x-real-ip') ?? '').trim();
}

/** Count one new client row (a registration, or a metadata document seen for
 *  the first time). Seconds to wait when over the limit, else null. Throws
 *  when the count cannot be kept. */
async function countClientWrite(db: PgDriver, ip: string): Promise<number | null> {
  const spent = await spendQuota(db, REGISTER_COUNTER, registerSpends(ip));
  return spent.ok ? null : spent.breach.retryAfter;
}

/** The same count for the authorize screen's first sight of a metadata
 *  document. Fails open like every other counter here (public-door-limits.ts);
 *  /oauth/register does not (registerClient, CVL-990). */
export async function spendClientWrite(db: PgDriver, ip: string): Promise<number | null> {
  try {
    return await countClientWrite(db, ip);
  } catch (error) {
    console.error('[cvl-oauth] registration counter unavailable, allowing:', error);
    return null;
  }
}

/**
 * CVL-1032: one line per refused registration, so the next refusal can be read from the logs. The error code and the
 * HOST of the first address automatic registration would refuse (`-` when none is at fault): never the whole address
 * and never the client's name, both the caller's own strings. A host from WHATWG URL holds no space or newline. An
 * address with no host (a private-use scheme) logs its scheme instead.
 */
function logRefusal(error: string, body: unknown): void {
  const uris = typeof body === 'object' && body !== null ? (body as { redirect_uris?: unknown }).redirect_uris : undefined;
  const bad = Array.isArray(uris) ? uris.find((u) => typeof u !== 'string' || !anonymousRedirectAllowed(u)) : undefined;
  let host = '-';
  try {
    if (typeof bad === 'string') {
      const url = new URL(bad);
      host = url.host || url.protocol;
      // A refused address may be any length up to the body cap (the 512-character limit is what refused it): keep the line
      // short. 253 is the longest DNS name, plus room for a port.
      if (host.length > 260) host = `${host.slice(0, 260)}…`;
    }
  } catch {
    host = '-';
  }
  console.warn(`[cvl-oauth] registration refused: ${error} host=${host}`);
}

async function registerClient(req: Request, db: PgDriver): Promise<Response> {
  // CVL-990: this door writes a row for anyone who asks, so with no count kept it is shut, not open.
  let retryAfter: number | null;
  try {
    retryAfter = await countClientWrite(db, callerIp(req));
  } catch (error) {
    console.error('[cvl-oauth] registration counter unavailable, refusing:', error);
    return oauthJson(
      503,
      { error: 'temporarily_unavailable', error_description: 'registration is not available just now — try again shortly' },
      { 'retry-after': '30' },
    );
  }
  if (retryAfter !== null) {
    return oauthJson(
      429,
      { error: 'invalid_client_metadata', error_description: `too many registrations — try again in ${retryAfter} seconds` },
      { 'retry-after': String(retryAfter) },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    logRefusal('invalid_client_metadata', null);
    return oauthJson(400, {
      error: 'invalid_client_metadata',
      error_description: 'the registration body is not JSON',
    });
  }

  const verdict = validateRegistration(body);
  if (!verdict.ok) {
    logRefusal(verdict.error, body);
    // RFC 7591 §3.2.2: 400 with `error` and `error_description`.
    return oauthJson(400, { error: verdict.error, error_description: verdict.description });
  }

  const unverified = verdict.client.redirect_uris.find((uri) => !anonymousRedirectAllowed(uri));
  if (unverified !== undefined) {
    logRefusal('invalid_redirect_uri', body);
    return oauthJson(400, {
      error: 'invalid_redirect_uri',
      error_description: `automatic registration sends a code over https only to a known product (claude.ai, chatgpt.com, vscode.dev, www.cursor.com); ${unverified} is not one — identify your app with a client metadata document (an https client_id) instead`,
    });
  }

  await upsertClient(db, verdict.client, verdict.registeredAt);
  const { client } = verdict;
  // 201 with the registration back, as RFC 7591 §3.2.1 specifies. NO
  // `registration_access_token` and NO `registration_client_uri`: those are the
  // handles for reading and updating a registration, and this server offers
  // neither operation — a client re-registers instead, which upserts. Emitting
  // a handle to a management endpoint that does not exist would be the same
  // class of claim as an `authorization_servers` URL that cannot complete a
  // dance.
  return oauthJson(201, {
    client_id: client.client_id,
    client_id_issued_at: Math.floor(Date.parse(client.created_at) / 1000),
    client_name: client.client_name,
    redirect_uris: client.redirect_uris,
    grant_types: client.grant_types,
    response_types: client.response_types,
    token_endpoint_auth_method: client.token_endpoint_auth_method,
    ...(client.scope === null ? {} : { scope: client.scope }),
  });
}
