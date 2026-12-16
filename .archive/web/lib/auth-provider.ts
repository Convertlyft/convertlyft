import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { getDb } from '@convertlyft/db';
import { mintAccountToken, verifyAccountToken } from './account';
import { assertProductionEnv } from './production-guard';

/**
 * Auth provider seam (CVL-64 / S1). Mirrors the db driver split: Supabase
 * Auth (GoTrue REST) when SUPABASE_URL + SUPABASE_ANON_KEY are set, a local
 * pglite-backed provider otherwise (dev/tests — no network). Tests may also
 * inject a provider (globalThis-pinned, same pattern as the session secret)
 * to spy on calls, e.g. the password-reset email.
 */

export type AuthProviderResult =
  | {
      ok: true;
      userId: string;
      email: string;
      accessToken: string;
      /** CVL-618: GoTrue's refresh token for this session, kept in the HttpOnly refresh cookie. The local provider has
       *  none (absent or null): its sessions are never renewed. */
      refreshToken?: string | null;
      /** Did this account pass OUR invite gate at creation (CVL-133)? Carried
       *  in GoTrue app_metadata, which the anon key cannot write — an
       *  out-of-band /signup account can never present it. */
      invited: boolean;
    }
  | { ok: false; status: 400 | 401 | 409 | 429 | 502; error: string };

export type PasswordUpdateResult = { ok: true } | { ok: false; status: 400 | 401 | 502; error: string };

/**
 * OPEN SIGNUP (D5, DESIGN.md §7.3) — an account created BEFORE the address is
 * proved. No session comes back, deliberately: there is nothing to hold a
 * session for yet, and minting one here would be the exact thing §7.3 forbids.
 */
export type UnverifiedSignUpResult =
  | { ok: true; userId: string; email: string }
  | { ok: false; status: 400 | 409 | 502; error: string };

/**
 * H11 (SPEED-SCALE-BUILD): the password rule, matching Supabase Auth on
 * production (minimum 10, leaked-password check on; GoTrue's bcrypt reads at
 * most 72 bytes). Every route that takes a new password asks `passwordRefusal`
 * BEFORE it spends a link or writes a row, so a refused password never costs a
 * person their one-time link.
 */
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 72;
export const PASSWORD_LENGTH_MESSAGE = `must be ${PASSWORD_MIN}-${PASSWORD_MAX} characters`;
export const LEAKED_PASSWORD_MESSAGE = 'has appeared in a known data leak — choose a different one';

/** The field refusal for a new password, or null when it may be used. */
export async function passwordRefusal(password: string): Promise<Response | null> {
  let message: string | null = null;
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) message = PASSWORD_LENGTH_MESSAGE;
  else if (await getAuthProvider().isLeakedPassword?.(password)) message = LEAKED_PASSWORD_MESSAGE;
  return message ? Response.json({ errors: [{ field: 'password', message }] }, { status: 400 }) : null;
}

/**
 * Have I Been Pwned's range check, the source Supabase's own check uses.
 * k-anonymity: only the first 5 hex characters of the password's SHA-1 leave
 * this server. Fails open (3 s cap): GoTrue still refuses a leaked password on
 * its side (probed on production 2026-10-12 on admin create and admin update).
 */
export async function isPwnedPassword(password: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const sha = createHash('sha1').update(password).digest('hex').toUpperCase();
  try {
    const res = await fetchImpl(`https://api.pwnedpasswords.com/range/${sha.slice(0, 5)}`, {
      headers: { 'add-padding': 'true' },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return false;
    const suffix = `${sha.slice(5)}:`;
    // Padding rows carry a count of 0 and are not leaks.
    return (await res.text()).split('\n').some((line) => line.startsWith(suffix) && !/:0\s*$/.test(line));
  } catch {
    return false;
  }
}

export interface AuthProvider {
  /** H11: whether this password is known from a data leak. Absent = not checked here. */
  isLeakedPassword?(password: string): Promise<boolean>;
  signUp(email: string, password: string): Promise<AuthProviderResult>;
  /**
   * Create the account with the address UNCONFIRMED and return no session.
   *
   * Separate from `signUp` rather than a flag on it, because the two return
   * genuinely different things and a `string | null` access token would push
   * that difference out to every caller of the older method. `signUp` keeps
   * confirming on creation and is now used only by the test fixtures, which
   * want an account that can already sign in.
   */
  createUnverifiedUser(email: string, password: string): Promise<UnverifiedSignUpResult>;
  /**
   * Confirm an UNCONFIRMED row and REPLACE its password, in one write.
   *
   * For the invite link (app/api/auth/join) and the verification link
   * (app/api/auth/verify): each holder has proved the mailbox, and whoever typed
   * the row's first password never did. Confirming without replacing the
   * password would hand that earlier stranger a working account on somebody
   * else's address — which is why there is no confirm-only method any more.
   * Callers must never aim this at a confirmed row.
   */
  adoptUnverifiedUser(userId: string, password: string): Promise<boolean>;
  /** `clientIp` (H8): forwarded to Supabase Auth so its own limits see the person, not our server. */
  signIn(email: string, password: string, clientIp?: string): Promise<AuthProviderResult>;
  /** Ends every session on the account (scope=global). False when the provider did not confirm it. */
  signOut(accessToken: string): Promise<boolean>;
  /** CVL-704: a recovery link for a confirmed account, made with the service role and mailed by us (Resend), not by
   *  Supabase, so it spends no project-wide mail hour. The same link the provider's own mail carries; null when none. */
  generateRecoveryLink(email: string): Promise<string | null>;
  /** Set a new password using the access token from the reset email link. */
  updatePassword(accessToken: string, password: string): Promise<PasswordUpdateResult>;
}

// --- Local provider (pglite auth.users shim + scrypt) ----------------------

/**
 * H7: the local provider (tests, local runs — refused in production by
 * production-guard) has no second factor to offer, so its tokens stand in for
 * a fully signed-in person. A test that needs an aal1 session mints one.
 */
const LOCAL_AAL = { aal: 'aal2' };

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password: string, stored: string | null): boolean {
  if (!stored) return false;
  const [scheme, salt, hex] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hex) return false;
  const expected = Buffer.from(hex, 'hex');
  const given = scryptSync(password, salt, 32);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// Local accounts exist ONLY via our signup route, which holds the invite
// gate before calling signUp — so every local account passed it (there is no
// out-of-band door into pglite). invited: true is a fact here, not a bypass.
const localProvider: AuthProvider = {
  async signUp(email, password) {
    const db = await getDb();
    if (await db.findAuthUserByEmail(email)) {
      return { ok: false, status: 409, error: 'an account with this email already exists' };
    }
    const userId = randomUUID();
    await db.createAuthUser(userId, email, hashPassword(password));
    await db
      .rawDriver()
      .exec('UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1', [userId]);
    return { ok: true, userId, email, accessToken: mintAccountToken(userId, email, undefined, LOCAL_AAL), invited: true };
  },

  async createUnverifiedUser(email, password) {
    const db = await getDb();
    if (await db.findAuthUserByEmail(email)) {
      return { ok: false, status: 409, error: 'an account with this email already exists' };
    }
    const userId = randomUUID();
    // email_confirmed_at stays NULL — that is what "unverified" means here, and
    // it is the same column real Supabase uses.
    await db.createAuthUser(userId, email, hashPassword(password));
    return { ok: true, userId, email };
  },

  async adoptUnverifiedUser(userId, password) {
    // CVL-400: false for a confirmed row — the same answer the Supabase provider gives.
    const adopted = await (await getDb())
      .rawDriver()
      .query(
        'UPDATE auth.users SET encrypted_password = $2, email_confirmed_at = now() WHERE id = $1 AND email_confirmed_at IS NULL RETURNING id',
        [userId, hashPassword(password)],
      );
    return adopted.length === 1;
  },

  async signIn(email, password) {
    const user = await (await getDb()).findAuthUserByEmail(email);
    if (!user || !verifyPassword(password, user.encrypted_password)) {
      return { ok: false, status: 401, error: 'invalid email or password' };
    }
    return {
      ok: true,
      userId: user.id,
      email: user.email,
      accessToken: mintAccountToken(user.id, user.email, undefined, LOCAL_AAL),
      invited: true,
    };
  },

  async signOut() {
    // Stateless local tokens — nothing to revoke.
    return true;
  },

  async generateRecoveryLink() {
    // No auth service to make one locally; the Supabase provider does.
    return null;
  },

  async updatePassword(accessToken, password) {
    const account = await verifyAccountToken(accessToken);
    if (!account) {
      return { ok: false, status: 401, error: 'this reset link is invalid or has expired' };
    }
    await (await getDb()).setAuthUserPassword(account.userId, hashPassword(password));
    return { ok: true };
  },
};

// --- Supabase provider (GoTrue REST, no SDK dependency) ---------------------

/**
 * Where a recovery email must send people back to. Without an explicit
 * redirect Supabase mails the project's Site URL, which is not the reset page
 * — the /reset view would be unreachable from the real flow. Overridable per
 * environment (preview/staging); defaults to the production origin.
 */
export function appOrigin(): string {
  return (process.env.CONVERTLYFT_APP_URL || 'https://convertlyft.example').replace(/\/$/, '');
}

/**
 * H8: the person's address for Supabase Auth's own rate limits. Every call
 * comes from our server, so without this GoTrue counts all of Convertlyft as
 * one client: its limits protect nobody and can block everybody at once. Only
 * honoured once the project trusts X-Forwarded-For (a Supabase Auth setting).
 * `clientIp` is the platform-written x-real-ip (lib/rate-limit.ts), never a
 * client-sent header.
 */
function forwardedFor(clientIp: string | undefined): Record<string, string> | undefined {
  return clientIp && clientIp !== 'unknown' ? { 'x-forwarded-for': clientIp } : undefined;
}

/**
 * CVL-704: the auth project's custom domain (since 10 Oct). GoTrue builds its links there, while SUPABASE_URL is still
 * the project's supabase.co URL, so a recovery link on this host is our own too (prod check, 7 Nov).
 * ponytail: the one custom domain, as a constant; a setting the day an environment has another.
 */
const CUSTOM_AUTH_ORIGIN = 'https://auth.convertlyft.example';

function supabaseProvider(baseUrl: string, anonKey: string, serviceRoleKey?: string): AuthProvider {
  const headers = { apikey: anonKey, 'content-type': 'application/json' };

  async function post(path: string, body: unknown, extra?: Record<string, string>): Promise<Response> {
    return fetch(`${baseUrl}/auth/v1${path}`, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000), // CVL-400: a hung auth provider never holds a sign-in open
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    });
  }

  function sessionResult(payload: {
    access_token?: string;
    refresh_token?: string;
    user?: { id?: string; email?: string; app_metadata?: { cvl_invited?: unknown } };
  }): AuthProviderResult {
    const userId = payload.user?.id;
    const email = payload.user?.email;
    if (!payload.access_token || !userId || !email) {
      // OPEN SIGNUP INVERTED THIS. It used to read "invite-gated signup
      // requires email confirmation to be disabled", because `signUp` created
      // the account and then immediately spent a password grant to get a
      // session — and GoTrue answers that grant with no session while the
      // address is unconfirmed. Open signup does not do that: it calls
      // `createUnverifiedUser`, which never asks for a session, and the session
      // is minted later by an ordinary sign-in against a confirmed address.
      // So reaching here now means a genuine upstream failure rather than a
      // project-configuration mismatch, and the log says so. Still the server
      // log only — never a customer's screen.
      console.error('Supabase Auth returned no session for a password grant');
      return { ok: false, status: 502, error: 'could not finish creating the account' };
    }
    return {
      ok: true,
      userId,
      email,
      accessToken: payload.access_token,
      refreshToken: typeof payload.refresh_token === 'string' ? payload.refresh_token : null,
      // Absent reads as false — the strictest gate path, never a bypass.
      invited: payload.user?.app_metadata?.cvl_invited === true,
    };
  }

  return {
    async signUp(email, password) {
      // CVL-133: admin-create with the service role, never the public
      // /signup. The route already held the invite gate before calling this,
      // and app_metadata is writable only through admin endpoints — so
      // cvl_invited is the unforgeable receipt of that gate.
      //
      // CVL-229, applied to production 2026-08-18: the public /signup is now
      // REFUSED for the email provider by the GoTrue before-user-created hook
      // (403 signups are invite-only, no row written). `disable_signup` is
      // still FALSE and must stay so — the flag would also block new-user
      // OAuth signups, which is why this is a hook and not a flag.
      //
      // The receipt below is not made redundant by that. The hook is prod
      // auth CONFIG, not code: any environment stood up from this repository
      // without it has the old hole, rows minted before 2026-08-18 are still
      // there, and rolling the hook back returns the hole. Login refusing a
      // cookie to an account with no receipt is the guarantee that survives
      // all three.
      if (!serviceRoleKey) {
        console.error('signup unavailable: SUPABASE_SERVICE_ROLE_KEY is not set');
        return { ok: false, status: 502, error: 'could not finish creating the account' };
      }
      const res = await post(
        '/admin/users',
        { email, password, email_confirm: true, app_metadata: { cvl_invited: true } },
        { apikey: serviceRoleKey, authorization: `Bearer ${serviceRoleKey}` },
      );
      if (!res.ok) {
        // GoTrue's own words never leave this function: "already been
        // registered" becomes our conflict sentence, its own length wording
        // is replaced by ours (H11: 10-72), and anything else
        // stays behind a string of ours.
        const detail = ((await res.json().catch(() => null)) as { msg?: string } | null)?.msg;
        if (res.status === 422 || res.status === 400) {
          if (detail && /already (been )?registered/i.test(detail)) {
            return { ok: false, status: 409, error: 'an account with this email already exists' };
          }
          if (detail && /password|characters/i.test(detail)) {
            return { ok: false, status: 409, error: `password ${PASSWORD_LENGTH_MESSAGE}` };
          }
          return { ok: false, status: 409, error: 'could not create the account' };
        }
        return { ok: false, status: 502, error: 'Supabase Auth signup failed' };
      }
      // Admin-create returns the user but no session; the password grant
      // mints it — same call a later sign-in makes.
      const grant = await post('/token?grant_type=password', { email, password });
      if (!grant.ok) {
        return { ok: false, status: 502, error: 'could not finish creating the account' };
      }
      return sessionResult((await grant.json()) as Parameters<typeof sessionResult>[0]);
    },

    /**
     * OPEN SIGNUP's creation path (DESIGN.md §7.3).
     *
     * Still `POST /admin/users` with the service role, and that choice is now
     * load-bearing for a second reason: the Before User Created hook
     * (`lib/gotrue-hook.ts`) refuses `provider === "email"`, and it fires at
     * `signup.go:156` and `external.go:234` and NOWHERE in `admin.go`. So our
     * own open signup goes around the hook, while the anon key — which ships in
     * the client bundle — still cannot mint a row through the public endpoint.
     * Opening signup did not require reopening that door, and the hook is
     * therefore unchanged by this work.
     *
     * `email_confirm: false` is the whole difference from `signUp` above. It
     * creates the row unconfirmed and sends nothing: GoTrue's own mailer fires
     * on the public `/signup` and `/recover`, not on an admin create, so there
     * is no second email racing ours.
     */
    async createUnverifiedUser(email, password) {
      if (!serviceRoleKey) {
        console.error('signup unavailable: SUPABASE_SERVICE_ROLE_KEY is not set');
        return { ok: false, status: 502, error: 'could not finish creating the account' };
      }
      const res = await post(
        '/admin/users',
        // cvl_invited is kept as a RECEIPT that this row came through our own
        // route. It is no longer a DOOR — see app/api/auth/login/route.ts, and
        // the report for why leaving it as one would have let any account in.
        { email, password, email_confirm: false, app_metadata: { cvl_invited: true } },
        { apikey: serviceRoleKey, authorization: `Bearer ${serviceRoleKey}` },
      );
      if (res.ok) {
        const payload = (await res.json().catch(() => null)) as { id?: string; email?: string } | null;
        if (!payload?.id) {
          return { ok: false, status: 502, error: 'could not finish creating the account' };
        }
        return { ok: true, userId: payload.id, email: payload.email ?? email };
      }
      // GoTrue's own words never leave this function, same rule as signUp.
      const detail = ((await res.json().catch(() => null)) as { msg?: string } | null)?.msg;
      if (res.status === 422 || res.status === 400) {
        if (detail && /already (been )?registered/i.test(detail)) {
          return { ok: false, status: 409, error: 'an account with this email already exists' };
        }
        return { ok: false, status: 400, error: 'could not create the account' };
      }
      return { ok: false, status: 502, error: 'Supabase Auth signup failed' };
    },

    async adoptUnverifiedUser(userId, password) {
      if (!serviceRoleKey) {
        console.error('cannot adopt an account: SUPABASE_SERVICE_ROLE_KEY is not set');
        return false;
      }
      // CVL-400: never a confirmed row (see the interface). A verify link pressed again after a failed
      // provisioning reaches here with the account already confirmed; replacing its password then would
      // let whoever holds the spent link take the account.
      const current = await fetch(`${baseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        headers: { ...headers, apikey: serviceRoleKey, authorization: `Bearer ${serviceRoleKey}` },
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null);
      if (current?.ok !== true) return false;
      const user = (await current.json().catch(() => null)) as { email_confirmed_at?: string | null } | null;
      if (!user || user.email_confirmed_at) return false;
      const res = await fetch(`${baseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: 'PUT',
        signal: AbortSignal.timeout(10_000),
        headers: {
          ...headers,
          apikey: serviceRoleKey,
          authorization: `Bearer ${serviceRoleKey}`,
        },
        body: JSON.stringify({ password, email_confirm: true }),
      }).catch(() => null);
      return res?.ok === true;
    },

    isLeakedPassword: (password) => isPwnedPassword(password),

    async signIn(email, password, clientIp) {
      const res = await post('/token?grant_type=password', { email, password }, forwardedFor(clientIp));
      // GoTrue's own /token limit (one bucket for every sign-in while Sb-Forwarded-For is off): busy, never a wrong
      // password, which would also count against this address's sign-in lock (review of #1791, Tier 2).
      if (res.status === 429) return { ok: false, status: 429, error: 'Sign-in is busy right now. Try again in a minute.' };
      if (!res.ok) {
        // An unconfirmed address lands here too (GoTrue 400 "Email not
        // confirmed"). It is deliberately not told apart from a wrong password:
        // both are "you are not getting a session", and separating them would
        // be a free "is this address registered?" oracle now that anyone in the
        // world may create an account.
        return { ok: false, status: 401, error: 'invalid email or password' };
      }
      return sessionResult((await res.json()) as Parameters<typeof sessionResult>[0]);
    },

    async signOut(accessToken) {
      // CVL-1074: every session on the account, by name rather than by GoTrue's default.
      const res = await post('/logout?scope=global', {}, { authorization: `Bearer ${accessToken}` }).catch(() => null);
      return res?.ok === true;
    },

    async generateRecoveryLink(email) {
      // CVL-704: GoTrue's admin generate_link makes the link /recover would mail, and mails nothing. It lands where
      // /recover's does (redirect_to, the fragment ChoosePassword's sibling reads). Only a link on our own auth host is
      // taken: the mail carries it, so nothing else may.
      if (!serviceRoleKey) return null;
      const res = await post('/admin/generate_link', { type: 'recovery', email, redirect_to: `${appOrigin()}/app/` },
        { apikey: serviceRoleKey, authorization: `Bearer ${serviceRoleKey}` }).catch(() => null);
      if (!res?.ok) return null;
      const body = (await res.json().catch(() => null)) as { action_link?: unknown; properties?: { action_link?: unknown } } | null;
      const link = body?.action_link ?? body?.properties?.action_link;
      if (typeof link !== 'string') return null;
      try {
        const origin = new URL(link).origin;
        return origin === new URL(baseUrl).origin || origin === CUSTOM_AUTH_ORIGIN ? link : null;
      } catch {
        return null;
      }
    },

    async updatePassword(accessToken, password) {
      const res = await fetch(`${baseUrl}/auth/v1/user`, {
        method: 'PUT',
        signal: AbortSignal.timeout(10_000),
        headers: { ...headers, authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ password }),
      });
      if (res.ok) return { ok: true };
      if (res.status === 401 || res.status === 403) {
        return { ok: false, status: 401, error: 'this reset link is invalid or has expired' };
      }
      // GoTrue's msg is vendor text — it stays out of the response entirely.
      if (res.status === 400 || res.status === 422) {
        return { ok: false, status: 400, error: 'could not set that password' };
      }
      return { ok: false, status: 502, error: 'Supabase Auth password update failed' };
    },
  };
}

// --- Selection + test seam --------------------------------------------------

const GLOBAL_KEY = '__convertlyftAuthProvider__';
const g = globalThis as Record<string, unknown>;

// CVL-25 / M2: refuse at LOAD, once, naming the missing variable — the shape
// scripts/digest-cron.ts already uses for DATABASE_URL. Falling through to the
// local provider in production is not a degraded mode, it is a mode that
// writes scrypt hashes into GoTrue's bcrypt column and locks accounts out
// permanently while password reset answers 200. Inert in dev and tests, which
// have no DATABASE_URL and are not NODE_ENV=production.
assertProductionEnv();

/** Test seam: inject a provider (pass null to restore selection by env). */
export function setAuthProviderForTesting(provider: AuthProvider | null): void {
  if (provider) g[GLOBAL_KEY] = provider;
  else delete g[GLOBAL_KEY];
}

export function getAuthProvider(): AuthProvider {
  const injected = g[GLOBAL_KEY] as AuthProvider | undefined;
  if (injected) return injected;
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (url && anonKey) {
    return supabaseProvider(url.replace(/\/$/, ''), anonKey, process.env.SUPABASE_SERVICE_ROLE_KEY);
  }
  // Only reachable in dev/test — assertProductionEnv above has already thrown
  // for any process that is serving real data.
  return localProvider;
}
