// What the admin sign-in and TOTP screens say for each server answer. Plain
// words, one line each, and nothing the server did not say.

const SIGN_IN = {
  not_admin: 'This Google account is not an admin.',
  email_unconfirmed: 'Google has not confirmed this address, so it cannot sign in here.',
  bad_state: 'The sign-in did not complete. Start again.',
  exchange_failed: 'Google sign-in did not complete. Start again.',
  not_configured: 'Admin sign-in is not configured on this deployment.',
  unavailable: 'The admin database did not answer. Nothing was signed in.',
};

/** The refusal line for #/login?error=<code>, or null when there is none. */
export function refusalText(hash) {
  const q = String(hash ?? '').split('?')[1] ?? '';
  const code = new URLSearchParams(q).get('error');
  if (!code) return null;
  return SIGN_IN[code] ?? 'Sign-in was refused.';
}

const TOTP = {
  wrong_code: 'That code did not match. Codes change every 30 seconds; try the current one.',
  bad_code: 'Enter the 6 digits from your authenticator app.',
  rate_limited: 'Too many codes in a minute. Wait a minute and try again.',
  signed_out: 'Your sign-in ended. Start again.',
  already_enrolled: 'An authenticator is already set up for this account. Enter its code.',
};

/** The line for a failed enrol/verify, by server code. */
export function totpErrorText(code) {
  return TOTP[code] ?? 'The code could not be checked. Try again.';
}
