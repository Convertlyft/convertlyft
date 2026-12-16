import { createHash, randomBytes } from 'node:crypto';
import {
  claimPendingInvites,
  listWorkspacesForUser,
  provisionWorkspace,
  seedOwnerMemberships,
  type PgDriver,
} from '@convertlyft/db';

/**
 * Sign-in with Google (CVL-129) — server-side PKCE against Supabase GoTrue,
 * no SDK. The browser only ever sees the authorize URL and a `?code=`; the
 * verifier lives in an HttpOnly cookie and the exchange happens in the
 * callback route, so the access token never appears in a URL, a Referer or
 * the browser history.
 *
 * The verifier cookie is also the login-CSRF defence: an attacker who
 * completes their OWN consent and replays the resulting code at a victim's
 * browser cannot exchange it — GoTrue bound that code to the attacker's
 * verifier, and the victim's cookie holds a different one (or none).
 *
 * CVL-130 generalized the spine: everything here is provider-agnostic except
 * the authorize URL's provider param — GitHub rides the same verifier cookie,
 * exchange and gate. The google-named exports stay as the canonical names.
 */

/** Door 5 of the gate leans on this set: an identity from ANY of these
 *  providers proves nothing about the invite gate — a DENIED sign-in still
 *  leaves its identity on the inert GoTrue row. It lives in its own leaf since
 *  CVL-229 so the signup hook can read it without loading a database driver;
 *  re-exported here because every existing caller imports it from this file. */
export { OAUTH_PROVIDERS, type OAuthProvider } from './oauth-providers';
import { OAUTH_PROVIDERS, type OAuthProvider } from './oauth-providers';

export interface GoogleAuthEnv {
  supabaseUrl: string;
  anonKey: string;
}

/** Same selection rule as lib/auth-provider: configured Supabase or nothing.
 *  There is no local-provider Google — dev without Supabase has no button. */
export function googleAuthEnv(): GoogleAuthEnv | null {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;
  return { supabaseUrl: url.replace(/\/$/, ''), anonKey };
}

export function mintCodeVerifier(): string {
  return randomBytes(32).toString('base64url');
}

export function googleAuthorizeUrl(
  env: GoogleAuthEnv,
  verifier: string,
  redirectTo: string,
): string {
  return oauthAuthorizeUrl(env, 'google', verifier, redirectTo);
}

export function oauthAuthorizeUrl(
  env: GoogleAuthEnv,
  provider: OAuthProvider,
  verifier: string,
  redirectTo: string,
): string {
  const url = new URL(`${env.supabaseUrl}/auth/v1/authorize`);
  url.searchParams.set('provider', provider);
  url.searchParams.set('redirect_to', redirectTo);
  url.searchParams.set(
    'code_challenge',
    createHash('sha256').update(verifier).digest('base64url'),
  );
  url.searchParams.set('code_challenge_method', 's256');
  return url.toString();
}

// --- State cookie: verifier + invite proof across the Google round-trip -----

/**
 * `__Host-` on purpose: the verifier cookie is the flow's CSRF binding, and a
 * host-only cookie an attacker can shadow from a sibling subdomain
 * (Domain=.convertlyft.example) would let them plant their OWN verifier and sign
 * a victim into the attacker's account. The prefix makes the browser refuse
 * any Domain-scoped impostor. The price is Path=/ (the prefix requires it) —
 * ten minutes of one extra cookie on requests, for a closed fixation class.
 */
export const OAUTH_STATE_COOKIE = '__Host-cvl_google_oauth';

/** One consent round-trip's worth of life. */
const STATE_COOKIE_ATTRS = 'Path=/; HttpOnly; SameSite=Lax; Secure';

export interface OAuthState {
  verifier: string;
  /** The two signup doors, carried through the redirect on the COOKIE — the
   *  H2 rule: invite material never travels in a URL. */
  inviteCode: string | null;
  inviteToken: string | null;
}

export function stateCookieHeader(state: OAuthState): string {
  const value = Buffer.from(
    JSON.stringify({ v: state.verifier, c: state.inviteCode, t: state.inviteToken }),
  ).toString('base64url');
  return `${OAUTH_STATE_COOKIE}=${value}; ${STATE_COOKIE_ATTRS}; Max-Age=600`;
}

export function clearStateCookieHeader(): string {
  return `${OAUTH_STATE_COOKIE}=; ${STATE_COOKIE_ATTRS}; Max-Age=0`;
}

export function readOAuthState(req: Request): OAuthState | null {
  const header = req.headers.get('cookie');
  if (!header) return null;
  for (const pair of header.split(';')) {
    const [name, ...rest] = pair.trim().split('=');
    if (name !== OAUTH_STATE_COOKIE) continue;
    try {
      const raw = JSON.parse(Buffer.from(rest.join('='), 'base64url').toString('utf8')) as {
        v?: unknown;
        c?: unknown;
        t?: unknown;
      };
      if (typeof raw.v !== 'string' || raw.v.length === 0) return null;
      return {
        verifier: raw.v,
        inviteCode: typeof raw.c === 'string' && raw.c.length > 0 ? raw.c : null,
        inviteToken: typeof raw.t === 'string' && raw.t.length > 0 ? raw.t : null,
      };
    } catch {
      return null;
    }
  }
  return null;
}

// --- PKCE exchange -----------------------------------------------------------

export type GoogleExchange =
  | {
      ok: true;
      userId: string;
      email: string;
      accessToken: string;
      /** CVL-618: GoTrue's refresh token, kept in the HttpOnly refresh cookie by the callback. */
      refreshToken?: string | null;
      providers: string[];
      /** The provider's own `email_confirmed_at`, as a boolean. */
      emailVerified: boolean;
    }
  | { ok: false; error: string };

/** Test seam for the upstream GoTrue call, globalThis-pinned like the auth
 *  provider's — vitest resets the module registry between files. */
const FETCH_KEY = '__convertlyftGoogleAuthFetch__';
const g = globalThis as Record<string, unknown>;

export function setGoogleAuthFetchForTesting(fetcher: typeof fetch | null): void {
  if (fetcher) g[FETCH_KEY] = fetcher;
  else delete g[FETCH_KEY];
}

function upstreamFetch(): typeof fetch {
  return (g[FETCH_KEY] as typeof fetch | undefined) ?? fetch;
}

export async function exchangePkceCode(
  env: GoogleAuthEnv,
  code: string,
  verifier: string,
): Promise<GoogleExchange> {
  let res: Response;
  try {
    res = await upstreamFetch()(`${env.supabaseUrl}/auth/v1/token?grant_type=pkce`, {
      method: 'POST',
      headers: { apikey: env.anonKey, 'content-type': 'application/json' },
      body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
    });
  } catch {
    return { ok: false, error: 'could not reach Supabase Auth' };
  }
  if (!res.ok) {
    // GoTrue's wording stays server-side; the callback only redirects anyway.
    return { ok: false, error: `Supabase Auth exchange failed (${res.status})` };
  }
  const payload = (await res.json().catch(() => null)) as {
    access_token?: string;
    refresh_token?: string;
    user?: {
      id?: string;
      email?: string;
      email_confirmed_at?: string | null;
      identities?: Array<{ provider?: string }>;
    };
  } | null;
  const userId = payload?.user?.id;
  const email = payload?.user?.email;
  if (!payload?.access_token || !userId || !email) {
    return { ok: false, error: 'Supabase Auth exchange returned no session' };
  }
  return {
    ok: true,
    userId,
    email,
    accessToken: payload.access_token,
    refreshToken: typeof payload.refresh_token === 'string' ? payload.refresh_token : null,
    // OPEN SIGNUP reads this. It is the provider's own statement that the
    // address belongs to whoever just consented, and it is the OAuth
    // equivalent of the link we mail on the password path — GitHub in
    // particular will hand back an address it has not verified. Absent or
    // null reads as NOT verified: the strictest path, never a bypass.
    emailVerified: typeof payload.user?.email_confirmed_at === 'string',
    // Missing identities read as [] — the strictest gate path, never a bypass.
    providers: (payload.user?.identities ?? [])
      .map((identity) => identity.provider)
      .filter((provider): provider is string => typeof provider === 'string'),
  };
}

// --- The gate ----------------------------------------------------------------

export interface GoogleGateInput {
  userId: string;
  email: string;
  /** Identity providers on the GoTrue user, from the exchange response. */
  providers: string[];
  /** Did the provider itself verify this address (`email_confirmed_at`)?
   *  Door 6 below turns on it and nothing else. */
  emailVerified: boolean;
  inviteCode: string | null;
  inviteToken: string | null;
}

export type GoogleGateResult =
  | { allowed: true; next: '/app' | '/onboarding' }
  | {
      allowed: false;
      /** True when WE failed (a claim error), not when the person lacks an
       *  invite — the difference between "try again" and "get an invite",
       *  and saying the second when the first is true would assert a fact
       *  the system never established. */
      retry: boolean;
    };

/**
 * Held at the CALLBACK, before the account cookie is minted — creating a
 * workspace needs only that cookie, so an ungated OAuth landing would be an
 * invite bypass. GoTrue has already created the user by the time we run;
 * denial means the row stays inert: no cookie, no membership, nothing it can
 * do. The same person coming back with a real invite claims it then.
 *
 * Doors, in order of what they prove (mirrors signup + login):
 *  1. OWNER_EMAIL — cutover parity with signup's seeding.
 *  2. A pending invite TOKEN written for this exact address (H2: never the
 *     address alone). Claiming it here IS the sign-in's join, like login's.
 *  3. Existing workspace membership — a returning account.
 *  4. A valid INVITE_CODES entry carried through the flow — signup's first
 *     door, landing on onboarding like a fresh signup does.
 *  5. A NON-OAUTH identity (password signup) — that flow held the invite
 *     gate, so this sign-in is just a second way into a vetted account.
 *     Another OAuth provider's identity proves nothing: a DENIED google
 *     sign-in leaves a google identity on the inert row, and counting it
 *     here would let the github door wave that person through (CVL-130).
 *  6. OPEN SIGNUP (D5, DESIGN.md §7.3) — a PROVIDER-VERIFIED address, which is
 *     provisioned a workspace here and now.
 *
 * WHY DOOR 6 DOES NOT WEAKEN THE SECOND GATE. `staging/api/_lib/gate.mjs:73-77`
 * refuses a cookie to anyone who is neither OWNER_EMAIL nor already a
 * `workspace_members` row, and it is unchanged. What door 6 changes is not the
 * predicate but the population: a verified stranger becomes a member, of their
 * own new workspace, a few milliseconds before that predicate is evaluated. The
 * refusal for everyone else is exactly as it was — and the refusal for an
 * address the PROVIDER did not verify is exactly as it was too, which is the
 * whole reason `emailVerified` is read rather than assumed. GitHub will hand
 * back an unverified address; on the password path we would be mailing a link
 * to prove it, and there is no honest reason to accept less here.
 *
 * Door 6 is LAST on purpose. Every door above it either proves something
 * stronger or lands the person somewhere they already belong, and reaching an
 * existing workspace must never be answered by making a new one.
 */
export async function gateOAuthAccount(
  db: PgDriver,
  input: GoogleGateInput,
): Promise<GoogleGateResult> {
  const ownerEmail = process.env.OWNER_EMAIL;
  if (ownerEmail && ownerEmail.trim().toLowerCase() === input.email.toLowerCase()) {
    try {
      await seedOwnerMemberships(db, input.email);
    } catch (error) {
      console.error('owner membership seeding failed (re-run seed_owner_memberships):', error);
    }
  }

  // Unlike login (where the password already proved the account), the claim
  // here can BE the authorization — so a claim failure fails closed AND says
  // so: this person may well hold a real invite, and "you have no invite"
  // would be a sentence the system cannot back. The invite stays pending;
  // the next attempt claims it.
  let joined: string[] = [];
  try {
    joined = await claimPendingInvites(db, input.userId, input.email, input.inviteToken);
  } catch (error) {
    console.error('invite claim failed (retried on next google sign-in):', error);
    return { allowed: false, retry: true };
  }

  const memberships = await listWorkspacesForUser(db, input.userId);
  if (joined.length > 0 || memberships.length > 0) {
    return { allowed: true, next: '/app' };
  }

  const codes = (process.env.INVITE_CODES ?? '')
    .split(',')
    .map((code) => code.trim())
    .filter((code) => code.length > 0);
  if (codes.length > 0 && input.inviteCode !== null && codes.includes(input.inviteCode)) {
    return { allowed: true, next: '/onboarding' };
  }

  if (input.providers.some((provider) => !OAUTH_PROVIDERS.has(provider))) {
    return { allowed: true, next: '/onboarding' };
  }

  // Door 6 — open signup. The provider verified the address, so this is the
  // OAuth path's equivalent of following the link we mail, and it buys the same
  // one thing: a workspace with this account as its owner.
  //
  // `/app`, NOT `/onboarding`, and the difference matters. Doors 4 and 5 send
  // people to the wizard because they arrive owning nothing and the wizard's
  // FIRST STEP is creating the workspace (`submitSignup`'s own note, and
  // `submitSignin` encodes the same rule: zero workspaces means onboarding).
  // A door-6 arrival already has one, so the wizard would make a second. Install
  // is reachable from inside the app, and the app can tell a workspace that has
  // never received an event from one that has — which is the state §8 is built
  // around.
  if (input.emailVerified) {
    try {
      await provisionWorkspace(db, { userId: input.userId });
    } catch (error) {
      // Fail closed AND say it is ours: this person did nothing wrong, and
      // "you are not allowed in" would be a sentence we cannot back.
      console.error('open-signup provisioning failed on an OAuth landing:', error);
      return { allowed: false, retry: true };
    }
    return { allowed: true, next: '/app' };
  }

  return { allowed: false, retry: false };
}

/** CVL-129's name for the gate — same function, the gate never branched on
 *  which OAuth provider knocked. */
export const gateGoogleAccount = gateOAuthAccount;
