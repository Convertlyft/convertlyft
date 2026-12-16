// THE SIGN-IN GATE'S DECISIONS, as pure functions (app audit 2026-09-30,
// docs/design/app-audit-2026-09-30/01-first-day/sign-in/brief.json, critic r2
// passed). Which heading, which notice, where a refusal sits, what the tab
// says, which field the cursor starts in: all of it lives here so it can be
// pinned without a DOM (apps/web/tests/gate-copy.test.ts). The screens in
// components/SignInGate.jsx, PasswordReset.jsx and AcceptInvite.jsx only draw.

import { isPlainAddress } from './auth-forms';
import { SIGN_IN } from '../../../../../packages/db/src/sign-in-words';

/** The server's own rule (auth-provider.ts PASSWORD_MIN/MAX, H11: matches Supabase). */
export const PASSWORD_RULE = '10 to 72 characters.';

const SIGNUP_LEDE =
  'Convertlyft reads what people do on your site, says what is worth fixing, and sends fixes to your site’s code with your approval.';

/** Only `/oauth/authorize?…`, the device page `/app/device` (S16) or the
 *  Shopify link page `/shopify/link` (T15, the bare path: its token waits in
 *  sessionStorage) on this origin is ever followed (mirrors the sign-in callback). */
export function oauthReturnPath(raw) {
  if (!raw) return null;
  let value;
  try { value = decodeURIComponent(raw); } catch { return null; }
  if (value === SHOPIFY_LINK_PATH) return value;
  return /^\/(oauth\/authorize\?|app\/device(\?|$))/.test(value) && !/[\r\n\\]/.test(value) ? value : null;
}

const SHOPIFY_LINK_PATH = '/shopify/link';

/** The only names the heading prints. `app=` rides in the URL, so anybody can
 *  type it, and a crafted link must not read "Sign in to connect PayPal"
 *  (audit 2026-10-10). Anything else is "an app"; the consent screen after
 *  sign-in names the app from what the server checked. */
const SIGN_IN_APPS = new Set(['Claude', 'Claude Code', 'ChatGPT', 'VS Code', 'Cursor', 'Windsurf']);

/**
 * Agent Surface S3 / F1: is this sign-in part of connecting an AI app, and
 * which one? `next` (or the parked cvl_oauth_next cookie) must be the consent
 * screen. `app` is the authorization server's CHECKED name for the app; it is
 * absent for an unverified one, and anything not in SIGN_IN_APPS is dropped.
 * @param {string} search  window.location.search
 * @param {string | null} cookieNext  the raw cvl_oauth_next cookie value
 * @returns {{ app: string | null } | null}
 */
export function oauthSignIn(search, cookieNext) {
  const params = new URLSearchParams(search || '');
  const next = params.get('next');
  // The Shopify link page is a way back, not an app asking for access.
  const connect = (raw) => { const p = oauthReturnPath(raw); return p !== null && p !== SHOPIFY_LINK_PATH; };
  if (!connect(next ? encodeURIComponent(next) : null) && !connect(cookieNext)) return null;
  const app = (params.get('app') ?? '').trim();
  return { app: SIGN_IN_APPS.has(app) ? app : null };
}

/**
 * One heading. 'Welcome back' was wrong for most people here: the
 * confirmation email and thirteen marketing pages land on this screen.
 * @param {{ mode?: string, verified?: string | null, oauth?: { app: string | null } | null }} p
 */
export function gateHeading({ mode, verified, oauth = null }) {
  if (mode === 'signup') return { title: 'Create your account', lede: SIGNUP_LEDE };
  if (oauth) {
    return {
      title: `Sign in to connect ${oauth.app ?? 'an app'} to Convertlyft`,
      lede: 'You’ll choose which site it can read on the next screen. Nothing is shared until you press Allow.',
    };
  }
  if (verified === '1') {
    return {
      title: 'Your email is confirmed',
      lede: 'Sign in once with the password you just chose, and your dashboard opens.',
    };
  }
  return { title: 'Sign in to Convertlyft', lede: null };
}

/**
 * What arrived in the URL, for the notice slot above the doors. `strong` is
 * the address to set in bold, or null. A seen= value is printed only when it is
 * one plain address: anything else in a URL is somebody else's text.
 * @param {{ error?: string | null, seen?: string | null, verified?: string | null }} p
 * @returns {{ text: string, strong: string | null } | null}
 */
export function urlNotice({ error, seen, verified }) {
  if (error === 'not_allowed') {
    const tail = ', so we couldn’t open an account for it. Try a different account, or use your email below.';
    return isPlainAddress(seen)
      ? { text: `Google or GitHub didn’t confirm ${seen} as a verified address${tail}`, strong: seen }
      : { text: `Google or GitHub didn’t confirm that address as verified${tail}`, strong: null };
  }
  if (error) return { text: 'Sign-in didn’t finish. Try again.', strong: null };
  if (verified === '0') {
    return {
      // CVL-570: no "we'll offer a new link" at sign-in: an unconfirmed account has no password to sign in with.
      text: SIGN_IN.linkExpired,
      strong: null,
    };
  }
  return null;
}

/**
 * Where the form's own answer sits. A 401 goes under Password and marks both
 * fields (only the password when the address is locked to an invite); a 400
 * naming a field goes under that field; a 403 on sign-in is an address not
 * confirmed yet (login/route.ts answers it only to the right password; since
 * CVL-570 only accounts made before it), which offers the resend, unless it is
 * coded 'no_workspace' (CVL-870: a confirmed account in no workspace, where a
 * link would change nothing); everything else sits above the button.
 * @param {{ status?: number, field?: string | null, code?: string }} result
 * @param {{ lockedEmail?: boolean, mode?: string }} [opts]
 */
export function placeRefusal(result, { lockedEmail = false, mode = 'signin' } = {}) {
  const { status, field, code } = result ?? {};
  if (status === 401) return { slot: 'password', invalid: lockedEmail ? ['password'] : ['email', 'password'], unconfirmed: false };
  if (status === 400 && (field === 'email' || field === 'password')) return { slot: field, invalid: [field], unconfirmed: false };
  return { slot: 'form', invalid: [], unconfirmed: status === 403 && mode === 'signin' && code !== 'no_workspace' };
}

/**
 * The first field still to type, skipping a locked one, or null. The caller
 * only acts on it on a wide screen: at phone width nothing takes focus, so the
 * keyboard never covers the doors.
 * @param {Array<{ id: string, value?: string, locked?: boolean }>} fields
 */
export function firstEmptyField(fields) {
  return fields.find((f) => !f.locked && !String(f.value ?? '').trim())?.id ?? null;
}

const TITLES = {
  signin: 'Sign in',
  signup: 'Create account',
  checkEmail: 'Check your email',
  forgot: 'Forgot password',
  setPassword: 'Set a new password',
  choosePassword: 'Choose your password',
  saved: 'Password saved',
  invite: 'Invite',
};

/** The browser tab, so the email tab and the app tab can be told apart. */
export function gateTitle(screen, workspaceName) {
  if (screen === 'join' && workspaceName) return `Join ${workspaceName} — Convertlyft`;
  return `${TITLES[screen] ?? TITLES.invite} — Convertlyft`;
}

/**
 * GET /connect/team/invite answers 200 with the card or 404 for any link that
 * opens nothing (team-routes.ts). Anything else — no answer, a 5xx, a 429, a
 * body that is not a card — is our service, not the link.
 * @returns {'card' | 'dead' | 'unreachable'}
 */
export function inviteCardOutcome(status, body) {
  if (status === 200 && body && typeof body === 'object' && typeof body.workspaceName === 'string') return 'card';
  if (status === 404) return 'dead';
  return 'unreachable';
}

const ROLE_WORD = { admin: 'an Admin', member: 'a Member' };

/** The invite email's own heading and lead (notice-email-templates.ts). */
export function inviteCopy(card) {
  return {
    heading: `You’re invited to ${card.workspaceName}`,
    lede: `${card.invitedByEmail ?? 'Someone'} invited you to the ${card.workspaceName} workspace in Convertlyft, as ${ROLE_WORD[card.role] ?? 'a Member'}.`,
    expired: `Ask ${card.invitedByEmail ?? 'the person who invited you'} to send a new one.`,
  };
}

/** The invited address: a wrong-address bounce's for= when it is a plain address, else the card's. */
export function invitedAddress(card, forParam) {
  return isPlainAddress(forParam) ? forParam : card.email;
}

// THE CONFIRMATION ADDRESS. Kept from the "Check your email" moment so the
// confirmation landing can fill Email and start the cursor in Password. This
// browser only, never the URL, deleted once read, and every touch survives a
// storage that throws (a private window, blocked site data).
const PENDING_KEY = 'cvl_pending_address';

/** @typedef {Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null} KeyStore */

/**
 * window.localStorage, or null where reading it throws or there is no window.
 * @returns {KeyStore}
 */
export function browserStorage() {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** @param {string} email @param {KeyStore} [store] */
export function rememberPendingAddress(email, store = browserStorage()) {
  try {
    if (store && isPlainAddress(email)) store.setItem(PENDING_KEY, email);
  } catch {
    // Nothing kept: the landing just starts with an empty Email field.
  }
}

/** @param {KeyStore} [store] */
export function readPendingAddress(store = browserStorage()) {
  try {
    const v = store ? store.getItem(PENDING_KEY) : null;
    return isPlainAddress(v) ? v : '';
  } catch {
    return '';
  }
}

/** @param {KeyStore} [store] */
export function forgetPendingAddress(store = browserStorage()) {
  try {
    store?.removeItem(PENDING_KEY);
  } catch {
    // Nothing to forget.
  }
}

// THE DOOR USED LAST (front-end epic slice 4, the Linear pattern). Which way in
// this browser used last — google, github or email, never the address — so the
// sign-in screen can mark that one button. A convenience only: every touch
// survives a storage that throws, and anything else stored reads as nothing.
export const LAST_DOOR_KEY = 'cvl_last_door';
const DOORS = new Set(['google', 'github', 'email']);

/** @param {string} door @param {KeyStore} [store] */
export function rememberLastDoor(door, store = browserStorage()) {
  try {
    if (store && DOORS.has(door)) store.setItem(LAST_DOOR_KEY, door);
  } catch {
    // Nothing kept: the next visit just marks no door.
  }
}

/** @param {KeyStore} [store] @returns {'google' | 'github' | 'email' | null} */
export function readLastDoor(store = browserStorage()) {
  try {
    const v = store ? store.getItem(LAST_DOOR_KEY) : null;
    return v !== null && DOORS.has(v) ? /** @type {'google' | 'github' | 'email'} */ (v) : null;
  } catch {
    return null;
  }
}
