// Dashboard sign-in session — the SPA half of the auth gate.
//
// COOKIE ONLY. The gate build (VITE_AUTH_GATE=1) rides the same-origin auth
// functions: GET /api/auth/session answers 200 {email, name?, provider} off
// the HttpOnly __Host-cvl_account cookie (JS never sees the token), 200 {signed_in:false}
// when nobody is signed in (a 401 before CVL-462 row 27). Either is the endpoint answering "no" — authoritative.
//
// H1 (SPEED-SCALE-BUILD): the legacy connect-server fallback — a token parked
// in localStorage from a `#/auth?session=` landing, checked as a Bearer — is
// gone. A token script can read is a token an injected script can steal.
//
// FAIL CLOSED. No cookie, a 401, a garbage 200 body, an endpoint that isn't
// there — every one resolves to null, and null renders the sign-in gate. With
// the gate off (local preview, open) nothing is asked and the answer is null.

import { forgetBoot } from '../../shell/boot-hint';

let cached = null; // the last session a session endpoint validated
let inFlight = null; // one validation call no matter how many callers

// Read at call time, not module load, so tests can arm and disarm the gate.
const gateArmed = () => import.meta.env.VITE_AUTH_GATE === '1';

/** What the OAuth callback's 302 left in the hash, or null when the hash is
 *  anything else. Reads the raw hash directly — the router drops keys it
 *  doesn't know. Callbacks carry only refusals this way (#/auth?error=...&seen=...).
 *  verify= is where the emailed confirmation link lands (/api/auth/verify): the
 *  one-time token the person spends when they choose their password — NOT a
 *  session token, so it is never stored. verified=0 is a link that carried no
 *  usable token ('1' is what the link said before the password moved to
 *  confirmation). A `session=` key is ignored (H1). */
export function readAuthRedirect(hash) {
  const h = (hash ?? '').replace(/^#\/?/, '');
  if (!h.startsWith('auth')) return null;
  const q = new URLSearchParams(h.split('?')[1] ?? '');
  const error = q.get('error');
  const seen = q.get('seen');
  const v = q.get('verified');
  const verified = v === '1' || v === '0' ? v : null;
  const t = q.get('verify');
  const verify = t && /^[0-9a-f]{1,200}$/i.test(t) ? t : null;
  // CVL-567: the free scan email's link to a free account (/api/auth/scan-account), spent only on a press.
  const s = q.get('scan_account');
  const scanAccount = s && /^[0-9a-f]{64}$/.test(s) ? s : null;
  if (!error && !verified && !verify && !scanAccount) return null;
  return { error, seen, verified, verify, scanAccount };
}

let consumed; // the redirect, read once per page load — see below

/** The OAuth callback landing, consumed ONCE. StrictMode double-renders and
 *  double-effects the mount; any per-component guard can still read the
 *  already-cleaned hash on the second pass and forget a refusal. Module
 *  memory cannot. Cleans the URL before anything can bookmark it. */
export function consumeAuthRedirect() {
  if (consumed === undefined) {
    consumed = readAuthRedirect(window.location.hash);
    if (consumed) {
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${window.location.search}#/home`,
      );
    }
  }
  return consumed;
}

/** The last validated session, or null. */
export function currentSession() {
  return cached;
}

/** The same-origin cookie session, or null — a 401, any other status, a
 *  non-JSON body or a network failure all fail closed. */
async function resolveSession() {
  try {
    const res = await fetch('/api/auth/session', { credentials: 'include' });
    if (res.status !== 200) return null;
    const body = await res.json().catch(() => null);
    if (!body || typeof body !== 'object' || !('provider' in body)) return null;
    return { user_id: body.user_id ?? null, email: body.email ?? null, name: body.name ?? null, provider: body.provider };
  } catch {
    return null;
  }
}

/** The validated session, or null. Memoized: the dashboard, the menu and any
 *  future consumer share one in-flight validation and one answer. */
export function ensureSession() {
  if (cached) return Promise.resolve(cached);
  // Gate off: local preview runs open — nothing to ask.
  if (!gateArmed()) return Promise.resolve(null);
  if (!inFlight) {
    inFlight = resolveSession()
      .then((session) => {
        cached = session;
        return session;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

/** Best-effort server-side drop, then always clear locally: a signed-out
 *  owner must never stay signed in because a service was unreachable. The
 *  caller reloads; the expired cookie lands the next paint on the gate. */
export async function signOut() {
  // C7: the next load of this browser must not start reads before its check.
  forgetBoot();
  if (gateArmed()) {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } catch {
      // Unreachable: the cookie dies with its expiry; the local state clears below.
    }
  }
  forgetBoot(); // again: a read that landed during the logout may have written it
  cached = null;
  inFlight = null;
}

// AFTER A SIGN-OUT (front-end epic slice 4, owner 2026-10-14). The person
// lands on /app itself — no stale #/room hash, no query — and the sign-in
// screen says once that they are signed out (a sessionStorage flag, read and
// dropped by SignInGate). An invite page's "use a different account" is the one
// exception: it reloads in place, so the invite link is still there to accept.
export const SIGNED_OUT_KEY = 'cvl_signed_out';

const sessionStore = () => {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
};

/** @typedef {Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null} NoteStore */

/**
 * Where the browser goes once signOut() has run.
 * @param {Pick<Location, 'hash' | 'pathname' | 'replace' | 'reload'>} [loc]
 * @param {NoteStore} [store]
 */
export function afterSignOut(loc = window.location, store = sessionStore()) {
  // A team invite (#/invite/), a writer's brief invite (#/brief-invite/) or their one brief (#/writer-brief/, CVL-479)
  // stays on its link to sign in again.
  if (/^#\/?((brief-)?invite|writer-brief)\//.test(loc.hash ?? '')) {
    loc.reload();
    return;
  }
  try {
    store?.setItem(SIGNED_OUT_KEY, '1');
  } catch {
    // No note this time; the landing is the same.
  }
  loc.replace(loc.pathname);
}

/** Whether this tab just signed out. @param {NoteStore} [store] */
export function readSignedOutNote(store = sessionStore()) {
  try {
    return store?.getItem(SIGNED_OUT_KEY) === '1';
  } catch {
    return false;
  }
}

/** @param {NoteStore} [store] */
export function forgetSignedOutNote(store = sessionStore()) {
  try {
    store?.removeItem(SIGNED_OUT_KEY);
  } catch {
    // Nothing to forget.
  }
}

/** Tests run against one module instance — give them a clean slate. */
export function resetAuthForTesting() {
  cached = null;
  inFlight = null;
  consumed = undefined;
}
