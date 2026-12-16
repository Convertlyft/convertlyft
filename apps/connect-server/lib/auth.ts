import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { GITHUB_TIMEOUT_MS } from './github-app-client.ts';
import type http from 'node:http';
import { authAllowlist, type AuthAllowlist, type ConnectConfig, type EnvMap } from './config.ts';
import { vendorUrl } from './vendor-endpoints.ts';

/**
 * The dashboard sign-in gate (Google + GitHub OAuth), living on the
 * connect-server because the Vite SPA must hold no secrets.
 *
 * THE FLOW. The SPA's sign-in card navigates the browser (top-level, no CORS)
 * to /auth/<provider>/start, which 302s to the provider's consent screen with
 * an HMAC-signed, 15-minute state (same pattern as lib/github-install.ts).
 * The provider returns the browser to /auth/<provider>/callback; we verify
 * the state, exchange the code, read the identity, check it against the
 * allowlist (lib/config.ts — absent env seeds the owner, an empty list lets
 * nobody in), mint an in-memory session, and 302 the browser back to the SPA
 * at #/auth?session=<token>. Every failure 302s to #/auth?error=<reason>
 * instead — the callback is a browser navigation, so a JSON error would
 * strand the owner on a blank page.
 *
 * SESSIONS ARE IN MEMORY. A Map from token to {email, login, provider,
 * expires} — seven-day expiry, gone on restart. Re-login after a restart is
 * acceptable for a local owner tool; persistence would buy nothing an owner
 * would notice and would hand a stolen database row seven days of access.
 *
 * REFUSALS NAME THE ACCOUNT. A not_allowed redirect carries `seen` — the
 * email/login the provider actually returned — so the owner staring at the
 * gate learns WHICH identity was refused, never why the check itself failed.
 * Nothing else about the exchange is ever reflected.
 */

export type AuthProvider = 'google' | 'github';

export interface AuthIdentity {
  /** The primary verified email, when the provider yielded one. */
  email: string | null;
  /** Every verified email seen (GitHub can hold several). */
  emails: string[];
  /** The GitHub login; null for Google. */
  login: string | null;
}

export interface Session {
  email: string | null;
  login: string | null;
  provider: AuthProvider;
  /** Epoch ms after which the token answers 401. */
  expires: number;
}

export const SESSION_TTL_MS = 7 * 24 * 60 * 60_000;
/** Long enough to read a consent screen, short enough that a leaked URL is
 *  stale by the time anyone finds it — the install state's exact trade-off. */
export const AUTH_STATE_TTL_MS = 15 * 60_000;

const AUTH_STATE_DOMAIN = 'cvl.auth.v1|';

function sign(message: string, key: string): string {
  return createHmac('sha256', key).update(`${AUTH_STATE_DOMAIN}${message}`).digest('hex');
}

/** Constant-time, length-checked first — timingSafeEqual THROWS on a length
 *  mismatch (see lib/github-install.ts, same rule). */
function sameDigest(a: string, b: string): boolean {
  const given = Buffer.from(a, 'utf8');
  const expected = Buffer.from(b, 'utf8');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** A nonce-stamped, HMAC-signed state. The nonce makes two states minted in
 *  the same millisecond differ; the signature is what makes any of them ours. */
export function createAuthState(nowMs: number, env: EnvMap = process.env): string | null {
  const key = env.CONNECT_STATE_SECRET;
  if (!key) return null;
  const message = `${randomBytes(8).toString('hex')}.${nowMs}`;
  return `${message}.${sign(message, key)}`;
}

export type AuthStateResult =
  | { ok: true }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'unconfigured' };

export function verifyAuthState(
  state: string | null,
  nowMs: number,
  env: EnvMap = process.env,
): AuthStateResult {
  const key = env.CONNECT_STATE_SECRET;
  if (!key) return { ok: false, reason: 'unconfigured' };
  if (!state) return { ok: false, reason: 'malformed' };
  const parts = state.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'malformed' };
  const [nonce, issuedAt, digest] = parts as [string, string, string];
  const issued = Number(issuedAt);
  if (!/^[0-9a-f]{16}$/.test(nonce) || !Number.isFinite(issued)) {
    return { ok: false, reason: 'malformed' };
  }
  if (!sameDigest(digest, sign(`${nonce}.${issuedAt}`, key))) {
    return { ok: false, reason: 'bad_signature' };
  }
  // Signature FIRST, clock second: an unsigned value has no trustworthy
  // timestamp to judge, and refusing it as "expired" would tell a forger
  // their signature was fine.
  if (nowMs - issued > AUTH_STATE_TTL_MS || issued > nowMs + 60_000) {
    return { ok: false, reason: 'expired' };
  }
  return { ok: true };
}

/** True when the provider's OAuth client pair is fully present. Its absence
 *  is OUR outage — the start route redirects error=unconfigured, never 500s. */
export function authProviderConfigured(provider: AuthProvider, env: EnvMap): boolean {
  return provider === 'google'
    ? Boolean(env.CONVERTLYFT_GOOGLE_OAUTH_CLIENT_ID && env.CONVERTLYFT_GOOGLE_OAUTH_CLIENT_SECRET)
    : Boolean(env.CONVERTLYFT_GITHUB_CLIENT_ID && env.CONVERTLYFT_GITHUB_CLIENT_SECRET);
}

/** Where to send the owner's browser. Null when unconfigured — the route
 *  redirects an error, not a broken link. */
export function authStartUrl(
  provider: AuthProvider,
  state: string,
  env: EnvMap,
  publicBase: string,
): string | null {
  if (!authProviderConfigured(provider, env)) return null;
  const redirectUri = `${publicBase}/auth/${provider}/callback`;
  if (provider === 'google') {
    const q = new URLSearchParams({
      client_id: env.CONVERTLYFT_GOOGLE_OAUTH_CLIENT_ID as string,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
    });
    return `${vendorUrl('google_accounts', '/o/oauth2/v2/auth')}?${q.toString()}`;
  }
  const q = new URLSearchParams({
    client_id: env.CONVERTLYFT_GITHUB_CLIENT_ID as string,
    redirect_uri: redirectUri,
    scope: 'read:user user:email',
    state,
  });
  return `${vendorUrl('github_web', '/login/oauth/authorize')}?${q.toString()}`;
}

export type IdentityResult =
  | { ok: true; identity: AuthIdentity }
  | { ok: false; reason: 'exchange_failed' };

/** Google: code → token → OpenID userinfo. An email Google itself reports as
 *  unverified is not an identity — fail closed. */
export async function googleIdentity(
  code: string,
  env: EnvMap,
  publicBase: string,
  fetchImpl: typeof fetch = fetch,
): Promise<IdentityResult> {
  try {
    const exchanged = await fetchImpl(vendorUrl('google_oauth2', '/token'), {
      method: 'POST',
      signal: AbortSignal.timeout(10_000), // CVL-400: a hung Google never holds the sign-in open
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_id: env.CONVERTLYFT_GOOGLE_OAUTH_CLIENT_ID,
        client_secret: env.CONVERTLYFT_GOOGLE_OAUTH_CLIENT_SECRET,
        code,
        redirect_uri: `${publicBase}/auth/google/callback`,
        grant_type: 'authorization_code',
      }),
    });
    if (!exchanged.ok) return { ok: false, reason: 'exchange_failed' };
    const tokens = (await exchanged.json()) as { access_token?: unknown };
    if (typeof tokens.access_token !== 'string' || tokens.access_token === '') {
      return { ok: false, reason: 'exchange_failed' };
    }
    const info = await fetchImpl(vendorUrl('google_openid', '/v1/userinfo'), {
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    if (!info.ok) return { ok: false, reason: 'exchange_failed' };
    const body = (await info.json()) as { email?: unknown; email_verified?: unknown };
    if (typeof body.email !== 'string' || body.email === '') {
      return { ok: false, reason: 'exchange_failed' };
    }
    if (body.email_verified === false) return { ok: false, reason: 'exchange_failed' };
    return { ok: true, identity: { email: body.email, emails: [body.email], login: null } };
  } catch {
    return { ok: false, reason: 'exchange_failed' };
  }
}

/** GitHub: code → token → /user (+/user/emails when the email is private).
 *  A 200-with-error-body from the code exchange is a refusal, not a token —
 *  GitHub answers bad_verification_code that way for a spent or forged code. */
export async function githubIdentity(
  code: string,
  env: EnvMap,
  publicBase: string,
  fetchImpl: typeof fetch = fetch,
): Promise<IdentityResult> {
  try {
    const exchanged = await fetchImpl(vendorUrl('github_web', '/login/oauth/access_token'), {
      method: 'POST',
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      headers: { Accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        client_id: env.CONVERTLYFT_GITHUB_CLIENT_ID,
        client_secret: env.CONVERTLYFT_GITHUB_CLIENT_SECRET,
        code,
        redirect_uri: `${publicBase}/auth/github/callback`,
      }),
    });
    if (!exchanged.ok) return { ok: false, reason: 'exchange_failed' };
    const tokens = (await exchanged.json()) as { access_token?: unknown };
    if (typeof tokens.access_token !== 'string' || tokens.access_token === '') {
      return { ok: false, reason: 'exchange_failed' };
    }
    const headers = {
      Authorization: `Bearer ${tokens.access_token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    const user = await fetchImpl(vendorUrl('github', '/user'), { headers, signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
    if (!user.ok) return { ok: false, reason: 'exchange_failed' };
    const profile = (await user.json()) as { login?: unknown; email?: unknown };
    if (typeof profile.login !== 'string' || profile.login === '') {
      return { ok: false, reason: 'exchange_failed' };
    }
    if (typeof profile.email === 'string' && profile.email !== '') {
      return { ok: true, identity: { email: profile.email, emails: [profile.email], login: profile.login } };
    }
    // Private email: the verified addresses live on their own route.
    const listed = await fetchImpl(vendorUrl('github', '/user/emails'), { headers, signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
    if (!listed.ok) return { ok: false, reason: 'exchange_failed' };
    const rows = (await listed.json()) as Array<{ email?: unknown; verified?: unknown; primary?: unknown }>;
    const verified = (Array.isArray(rows) ? rows : [])
      .filter((r) => r.verified === true && typeof r.email === 'string')
      .map((r) => r.email as string);
    const primary =
      (Array.isArray(rows) ? rows : []).find(
        (r) => r.primary === true && r.verified === true && typeof r.email === 'string',
      )?.email ?? null;
    return {
      ok: true,
      identity: { email: (primary as string | null) ?? verified[0] ?? null, emails: verified, login: profile.login },
    };
  } catch {
    return { ok: false, reason: 'exchange_failed' };
  }
}

export type AllowResult = { allowed: true } | { allowed: false; seen: string };

/** The one door. Google is admitted on its (verified) email; GitHub on the
 *  login OR any verified email. A refusal names what was seen — that string
 *  is the only identity detail that ever crosses to the browser. */
export function identityAllowed(
  identity: AuthIdentity,
  provider: AuthProvider,
  allow: AuthAllowlist,
): AllowResult {
  const seenEmails = identity.emails.map((e) => e.toLowerCase());
  const emailHit = seenEmails.some((e) => allow.emails.includes(e));
  if (provider === 'google') {
    return emailHit
      ? { allowed: true }
      : { allowed: false, seen: identity.email ?? '(Google returned no email)' };
  }
  const login = identity.login?.toLowerCase() ?? null;
  if ((login !== null && allow.logins.includes(login)) || emailHit) return { allowed: true };
  const bits = [identity.login, ...identity.emails].filter((b): b is string => Boolean(b));
  return { allowed: false, seen: bits.join(' / ') || '(GitHub returned no identity)' };
}

export interface SessionStore {
  create(identity: AuthIdentity, provider: AuthProvider): string;
  lookup(token: string | null): Session | null;
  drop(token: string | null): void;
}

/** The in-memory session Map. `now` is injectable so tests can age a token
 *  past its expiry without waiting a week. */
export function createSessionStore(now: () => number = Date.now): SessionStore {
  const sessions = new Map<string, Session>();
  return {
    create(identity, provider) {
      const token = randomBytes(32).toString('hex');
      sessions.set(token, {
        email: identity.email,
        login: identity.login,
        provider,
        expires: now() + SESSION_TTL_MS,
      });
      return token;
    },
    lookup(token) {
      if (!token) return null;
      const session = sessions.get(token);
      if (!session) return null;
      if (session.expires <= now()) {
        sessions.delete(token);
        return null;
      }
      return session;
    },
    drop(token) {
      if (token) sessions.delete(token);
    },
  };
}

export interface AuthRouteDeps {
  env: EnvMap;
  config: ConnectConfig;
  fetchImpl: typeof fetch;
  sessions: SessionStore;
}

function redirect(res: http.ServerResponse, location: string): void {
  res.writeHead(302, { Location: location });
  res.end();
}

/** Back to the SPA, outcome in the hash. `session` on success; `error` (plus
 *  `seen` for not_allowed) on every failure shape. */
function back(res: http.ServerResponse, config: ConnectConfig, outcome: string): void {
  redirect(res, `${config.previewBaseUrl}/#/auth?${outcome}`);
}

function bearerToken(req: http.IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const m = /^Bearer\s+(\S+)\s*$/.exec(header);
  return m ? (m[1] as string) : null;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * The /auth/* route family, deliberately NOT role-gated — it is how somebody
 * signs in, so requiring a session here would be circular: start and callback
 * are top-level browser navigations gated by the signed state and the allowlist
 * instead; session and logout carry their own Bearer check. Answers false for
 * any path that is not its
 * own, so the caller's 404 keeps its meaning.
 */
export async function handleAuthRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: AuthRouteDeps,
): Promise<boolean> {
  const { env, config, fetchImpl, sessions } = deps;
  const path = url.pathname;
  const method = req.method ?? 'GET';

  const m = /^\/auth\/(google|github)\/(start|callback)$/.exec(path);
  if (m && method === 'GET') {
    const provider = m[1] as AuthProvider;
    if (m[2] === 'start') {
      const state = createAuthState(Date.now(), env);
      const target = state === null ? null : authStartUrl(provider, state, env, config.publicBase);
      // Unconfigured is OUR outage, said as a machine reason the SPA can show.
      if (target === null) back(res, config, 'error=unconfigured');
      else redirect(res, target);
      return true;
    }
    const state = verifyAuthState(url.searchParams.get('state'), Date.now(), env);
    if (!state.ok) {
      back(res, config, 'error=bad_state');
      return true;
    }
    const code = url.searchParams.get('code') ?? '';
    if (code === '') {
      back(res, config, 'error=exchange_failed');
      return true;
    }
    const identity =
      provider === 'google'
        ? await googleIdentity(code, env, config.publicBase, fetchImpl)
        : await githubIdentity(code, env, config.publicBase, fetchImpl);
    if (!identity.ok) {
      back(res, config, 'error=exchange_failed');
      return true;
    }
    const verdict = identityAllowed(identity.identity, provider, authAllowlist(env));
    if (!verdict.allowed) {
      back(res, config, `error=not_allowed&seen=${encodeURIComponent(verdict.seen)}`);
      return true;
    }
    const token = sessions.create(identity.identity, provider);
    back(res, config, `session=${token}`);
    return true;
  }

  if (path === '/auth/session' && method === 'GET') {
    const session = sessions.lookup(bearerToken(req));
    if (!session) {
      json(res, 401, { error: 'unauthorized' });
      return true;
    }
    json(res, 200, { email: session.email, login: session.login, provider: session.provider });
    return true;
  }

  if (path === '/auth/logout' && method === 'POST') {
    // Idempotent: dropping an unknown or absent token is the same 204 — a
    // logout must never tell a caller whether a token existed.
    sessions.drop(bearerToken(req));
    res.writeHead(204);
    res.end();
    return true;
  }

  return false;
}
