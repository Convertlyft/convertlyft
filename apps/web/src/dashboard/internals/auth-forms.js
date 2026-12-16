// Email + password against the same-origin auth routes — the SPA half of open
// signup (D5). POST /api/auth/signup answers 202 { status: 'verification_sent' }
// and sets NO cookie: the workspace and the cookie both arrive behind the mailed
// link. POST /api/auth/login answers 200 with the __Host-cvl_account cookie, and the
// caller reloads so ensureSession() reads it. Pure over fetch so the status →
// sentence mapping is testable without a DOM.

const PATHS = { signin: '/api/auth/login', signup: '/api/auth/signup' };

// /start hands the typed address over as /app/?email=…#/signup. Shape-checked
// here because it is a URL anyone can type: anything that is not one plain
// address is dropped, and the field starts empty as before.
const EMAIL_RE = /^[^\s@<>"'()]{1,64}@[^\s@<>"'()]{1,189}\.[A-Za-z]{2,}$/;

/** One plain address and nothing else — the check for any address that came in a URL. */
export function isPlainAddress(v) {
  return typeof v === 'string' && EMAIL_RE.test(v);
}

/** The ?email= of a query string when it is a plain address, else ''. */
export function prefilledEmail(search) {
  const v = new URLSearchParams(search ?? '').get('email') ?? '';
  return isPlainAddress(v) ? v : '';
}

/** The field a 400 names (body.errors[0].field), or null. */
const fieldOf = (body) => (typeof body?.errors?.[0]?.field === 'string' ? body.errors[0].field : null);

/** The server's refusal, as one plain sentence for the person typing. */
export function describeRefusal(status, body) {
  if (status === 401) return 'Email or password didn’t match.';
  if (status === 429) return 'Too many attempts. Wait a minute, then try again.';
  const field = body?.errors?.[0];
  if (field?.field && field?.message) return `${capitalise(field.field)} ${field.message}.`;
  if (typeof body?.error === 'string' && body.error) return `${capitalise(body.error)}.`;
  return 'That didn’t work. Try again.';
}

/**
 * { ok: true, workspaceId } on 200/202, else { ok: false, status, field,
 * message } — status 0 when the service could not be reached. Never throws.
 * The gate places the sentence by status (internals/gate-copy.js). workspaceId is the workspace a sign-in carrying an invite token just
 * joined, or null — the invite page lands there instead of reloading onto a
 * link that the sign-in has just used up.
 * @param {'signin' | 'signup'} mode
 * @param {{ email: string, password?: string, inviteToken?: string | null, captchaToken?: string | null, promo?: string | null }} credentials  password: sign-in only (CVL-570)
 * @param {typeof fetch} [fetchImpl]
 */
export async function submitCredentials(mode, { email, password, inviteToken, captchaToken, promo }, fetchImpl = fetch) {
  // CVL-570: sign-up sends no password; it is chosen once, on the emailed link's page.
  const payload = mode === 'signup' ? { email } : { email, password };
  // H10: the person check's token, once the server has asked for one.
  if (captchaToken) payload.captcha_token = captchaToken;
  // TEAM-INVITES S5: opened from an invite link, both doors carry the token so
  // login claims it at once and signup carries it to the verification that
  // claims it. Absent otherwise — an ordinary sign-in sends no such field.
  if (inviteToken) payload.invite_token = inviteToken;
  // D21 — the browser's IANA zone, captured at signup because afterwards the
  // moment is gone. The server discards anything it cannot resolve.
  if (mode === 'signup') payload.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // CVL-587: the ?promo= code the banner promised rides sign-up to the link, as it rides the provider doors.
  if (mode === 'signup' && promo) payload.promo = promo;
  let res;
  try {
    res = await fetchImpl(PATHS[mode], {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    return { ok: false, status: 0, field: null, message: 'Couldn’t reach the sign-in service. Try again.' };
  }
  const body = await res.json().catch(() => null);
  if (res.status === 200 || res.status === 202) {
    return { ok: true, workspaceId: typeof body?.workspace_id === 'string' ? body.workspace_id : null };
  }
  // CVL-870: the refusal's code (login's 'no_workspace') rides along so the gate can place it.
  const code = typeof body?.code === 'string' ? { code: body.code } : {};
  return { ok: false, status: res.status, field: fieldOf(body), message: describeRefusal(res.status, body), ...code, ...captchaKeyOf(body) };
}

/** H10: `{ captchaSiteKey }` (the PUBLIC Turnstile key) when the server asks for the person check, else nothing. */
function captchaKeyOf(body) {
  return body?.code === 'captcha_required' && typeof body.site_key === 'string' ? { captchaSiteKey: body.site_key } : {};
}

/**
 * A NEW invitee sets a password on the invite page and is in (POST
 * /api/auth/join). No address is sent: the server takes it from the invite, and
 * the link — mailed to that one address — is the proof they own it, so there is
 * no verification email on this door. A 409 means the address already has an
 * account; the page then offers sign-in, because this door never sets a
 * password on an account that exists. A 202 means the link was the inviter's
 * copy, not the emailed one: the verify email went to the invited address.
 * @param {string} token
 * @param {string} password
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ ok: boolean, workspaceId?: string, verificationSent?: boolean, email?: string | null, status?: number, field?: string | null, message?: string, accountExists?: boolean }>}
 */
export async function joinFromInvite(token, password, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl('/api/auth/join', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, password }),
    });
  } catch {
    return { ok: false, status: 0, field: null, message: 'Couldn’t reach the sign-in service. Try again.' };
  }
  const body = await res.json().catch(() => null);
  if (res.status === 200 && typeof body?.workspace_id === 'string') return { ok: true, workspaceId: body.workspace_id };
  // CVL-462 row 2: a copied (share) link proves nothing about the mailbox, so the server sent the
  // verify email to the invited address instead; the page shows "check your inbox" for it.
  if (res.status === 202 && body?.status === 'verification_sent') return { ok: true, verificationSent: true, email: typeof body.email === 'string' ? body.email : null };
  const refused = (message) => ({ ok: false, status: res.status, field: fieldOf(body), message });
  if (res.status === 409 && body?.error === 'unconfirmed_account') {
    // CVL-462 row 2: a copied link never takes over an address already waiting on its own confirmation.
    return refused('This address is waiting to be confirmed. Confirm it from your sign-up email, or ask for the invite to be sent again.');
  }
  if (res.status === 409) {
    return { ...refused('This address already has an account. Sign in to join.'), accountExists: true };
  }
  if (res.status === 404) return refused('This invite link doesn’t work any more. Ask for a new one.');
  if (res.status === 410) return refused('This invite has expired. Ask for a new one.');
  return refused(describeRefusal(res.status, body));
}

async function postJson(path, payload, fetchImpl, okFields = null) {
  try {
    const res = await fetchImpl(path, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 200) return okFields ? { ok: true, ...okFields(await res.json().catch(() => null)) } : { ok: true };
    const body = await res.json().catch(() => null);
    return {
      ok: false,
      status: res.status,
      field: fieldOf(body),
      message: describeRefusal(res.status === 401 ? 403 : res.status, body),
      ...captchaKeyOf(body),
    };
  } catch {
    return { ok: false, status: 0, field: null, message: 'Couldn’t reach the sign-in service. Try again.' };
  }
}

/**
 * TEAM-INVITES S7: ask for a reset link. The server answers 200 for any
 * well-formed address, so the page says the same thing whether or not the
 * account exists — nothing here tells anyone which addresses are registered.
 */
/**
 * @param {string} email
 * @param {typeof fetch} [fetchImpl]
 * @param {string | null} [captchaToken] H10: the person check's token, once the server asked for one.
 */
export async function requestPasswordReset(email, fetchImpl = fetch, captchaToken = null) {
  const payload = { email: String(email ?? '').trim() };
  if (captchaToken) payload.captcha_token = captchaToken;
  return postJson('/api/auth/reset', payload, fetchImpl);
}

/**
 * TEAM-INVITES S7: save a new password against the token the email link
 * carried. A 401 here is an expired or used link, and says so in the server's
 * own sentence rather than the sign-in form's "didn't match".
 */
export async function confirmPasswordReset(accessToken, password, fetchImpl = fetch) {
  // CVL-1074: endedEverywhere is true only when the server says every browser, AI app and token was signed out.
  return postJson('/api/auth/reset/confirm', { access_token: accessToken, password }, fetchImpl,
    (body) => ({ endedEverywhere: body?.ended_everywhere === true }));
}

/**
 * The emailed confirmation link: choose the password, which confirms the email
 * (POST /api/auth/verify). Sign-up takes no password (CVL-570), so the person
 * holding the link sets it here, the only place it is chosen. A 200 carries the confirmed address, for the
 * sign-in that follows. A 400 naming the password is the rule; any other 400
 * is a dead link (expired, used, or never issued — the server says one thing
 * for all of them).
 * CVL-587: promoStatus is the sign-up's ?promo= outcome (a word), or null; the landing carries it as the provider
 * doors' callback does.
 * @returns {Promise<{ ok: true, email: string, promoStatus: string | null } | { ok: false, status: number, field: string | null, message: string, deadLink: boolean }>}
 */
export async function confirmEmailWithPassword(token, password, fetchImpl = fetch, { join = false } = {}) {
  let res;
  try {
    res = await fetchImpl('/api/auth/verify', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      // CVL-612 P-01: take the invite's seat only when the page showed where and "Make my own workspace instead" is off.
      body: JSON.stringify({ token, password, ...(join ? { join: true } : {}) }),
    });
  } catch {
    return { ok: false, status: 0, field: null, message: 'Couldn’t reach the sign-in service. Try again.', deadLink: false };
  }
  const body = await res.json().catch(() => null);
  if (res.status === 200 && typeof body?.email === 'string') {
    return { ok: true, email: body.email, promoStatus: typeof body.promo_status === 'string' ? body.promo_status : null };
  }
  const field = fieldOf(body);
  return {
    ok: false,
    status: res.status,
    field,
    message: describeRefusal(res.status, body),
    deadLink: res.status === 400 && field !== 'password',
  };
}

/**
 * TEAM-INVITES S7: the recovery token in a Supabase reset link's fragment
 * (`#access_token=…&type=recovery`), or null. Only a RECOVERY fragment: a
 * signup confirmation carries an access token too, and must not open a
 * set-new-password page.
 */
export function recoveryTokenOf(hash) {
  const q = new URLSearchParams(String(hash ?? '').replace(/^#\/?/, ''));
  const token = q.get('access_token');
  return token && q.get('type') === 'recovery' ? token : null;
}

let heldRecovery; // the reset link's token, taken out of the address bar once per load

/**
 * H1 (SPEED-SCALE-BUILD): the reset link's recovery token, read ONCE and then
 * cleared from the address bar (to `#/reset`) so it is not left in history, a
 * bookmark or a screenshot for its hour of life. Held in module memory while
 * the address stays on `#/reset`; any other page lets it go.
 */
export function activeRecoveryToken() {
  if (typeof window === 'undefined') return null;
  if (heldRecovery === undefined) {
    heldRecovery = recoveryTokenOf(window.location.hash);
    if (heldRecovery) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/reset`);
    }
  }
  return heldRecovery && /^#\/?reset$/.test(window.location.hash) ? heldRecovery : null;
}

/** Tests run against one module instance — give them a clean slate. */
export function resetRecoveryForTesting() {
  heldRecovery = undefined;
}

/**
 * A dead (expired, used or garbage) reset link: GoTrue redirects back with an
 * error FRAGMENT, not a recovery token — measured 2026-09-30,
 * `#error=access_denied&error_code=otp_expired&error_description=…`. The gate
 * opens Forgot password with the reason instead of a page that never loads.
 */
export function deadResetLinkOf(hash) {
  const q = new URLSearchParams(String(hash ?? '').replace(/^#\/?/, ''));
  return q.get('error_code') === 'otp_expired';
}

function capitalise(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
