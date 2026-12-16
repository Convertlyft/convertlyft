// TWO-STEP SIGN-IN (H7, docs/design/SPEED-SCALE-BUILD.md). The calls behind the
// Settings section and the one sentence every refused change says. The server
// decides who needs it (packages/db mfa.ts): an owner changing the team or API
// tokens needs a sign-in that passed the second factor. Billing never does
// (owner ruling Q34, 2026-10-14).

/**
 * After "That didn't go through:" on the team screens — what is left when the
 * step-up prompt was closed. It names the code, because the person usually has
 * an authenticator already and only this sign-in has not confirmed it.
 */
export const TWO_STEP_REASON =
  'it needs the 6-digit code from your authenticator app. Confirm it, or set two-step sign-in up, in Settings under Two-step sign-in';

/** On its own, where a screen says a whole sentence. */
export const TWO_STEP_SENTENCE =
  'This change needs two-step sign-in first. Turn it on or confirm it in Settings, under Two-step sign-in. Nothing was changed.';

/** Whether an answer is the server asking for the second factor (both doors' shapes). */
export function isTwoStepRefusal(status, body) {
  return status === 403 && (body?.code === 'mfa_required' || body?.error === 'mfa_required');
}

/**
 * STEP-UP: run a change; if the answer is the two-step refusal, ask for the code
 * (`ask` resolves true once a code passed and the cookie is aal2, false if the
 * person closed the prompt), then run the very same change again. Closing the
 * prompt hands back the refusal, so the caller still says why nothing changed.
 * @template {{ status: number, body: any }} R
 * @param {() => Promise<R>} call
 * @param {() => Promise<boolean>} ask
 * @returns {Promise<R>}
 */
export async function withStepUp(call, ask) {
  const first = await call();
  if (!isTwoStepRefusal(first.status, first.body)) return first;
  if (!(await ask())) return first;
  return call();
}

/** A refusal word in people's words, for the screens that print the word after a colon. */
export function refusalReason(error) {
  return error === 'mfa_required' ? TWO_STEP_REASON : error;
}

const PATH = '/api/auth/mfa';

async function call(method, body, fetchImpl) {
  try {
    const res = await fetchImpl(PATH, {
      method,
      credentials: 'include',
      headers: body ? { 'content-type': 'application/json' } : {},
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

export const twoStepStatus = (fetchImpl = fetch) => call('GET', null, fetchImpl);
export const startTwoStep = (fetchImpl = fetch) => call('POST', { step: 'enroll' }, fetchImpl);
export const confirmTwoStep = (code, factorId, fetchImpl = fetch) =>
  call('POST', { step: 'verify', code, ...(factorId ? { factor_id: factorId } : {}) }, fetchImpl);
export const spendRecoveryCode = (code, fetchImpl = fetch) => call('POST', { step: 'recover', code }, fetchImpl);
/** Ten new recovery codes, replacing any left. Needs this sign-in confirmed. */
export const regenerateCodes = (fetchImpl = fetch) => call('POST', { step: 'regenerate' }, fetchImpl);
/** Remove the authenticator and every code. Needs this sign-in confirmed. */
export const turnOffTwoStep = (fetchImpl = fetch) => call('POST', { step: 'disable' }, fetchImpl);

/** The recovery codes as the .txt the Download button saves. */
export function codesFile(codes) {
  const head = 'Convertlyft recovery codes\nEach code works once, if you lose your phone. Keep them somewhere other than your phone.';
  return `${head}\n\n${codes.join('\n')}\n`;
}

/** What a failed code press says. */
export function codeProblem(status, body) {
  if (status === 0) return 'Couldn’t reach the sign-in service. Try again.';
  if (status === 429) return 'That was a lot of tries. Wait a minute, then enter the newest code.';
  if (body?.error === 'bad_code') return 'That code didn’t match. Codes change every 30 seconds — enter the one showing now.';
  return 'That didn’t go through. Try again in a moment.';
}

/**
 * The section's state from GET /api/auth/mfa, as the words it shows.
 * @param {{ enrolled?: boolean, aal?: string | null, recovery_codes_left?: number } | null} s
 */
export function twoStepLine(s) {
  if (!s) return null;
  if (!s.enrolled) {
    return 'Off. Turn it on to change the team or API tokens if you own a site — Convertlyft asks for a code from an authenticator app on your phone.';
  }
  const left = Number(s.recovery_codes_left ?? 0);
  const confirmed = s.aal === 'aal2';
  // An authenticator set up on the admin host arrives with no customer codes.
  const codes =
    left > 0
      ? `${left} recovery code${left === 1 ? '' : 's'} left.`
      : `No recovery codes yet — ${confirmed ? 'make some below' : 'confirm, then make some'}.`;
  return confirmed
    ? `On, and confirmed for this sign-in. ${codes}`
    : `On. Confirm it with a code to change the team or API tokens during this sign-in. ${codes}`;
}
