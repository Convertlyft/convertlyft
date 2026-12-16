import { createEmailVerification, type PgDriver } from '@convertlyft/db';
import { getTransactionalEmailProvider } from '@convertlyft/db/transactional-email';
import { renderVerifyEmail } from '@convertlyft/db/verify-email-template';
import { renderResetEmail } from '@convertlyft/db/reset-email-template';
import { captureAndSend } from '@convertlyft/db/server-errors';
import { appOrigin, getAuthProvider } from './auth-provider';
import { mailboxKey, sharedWindowLimit } from './rate-limit';

/** The per-address hourly budget of sign-up mails, shared by every door that sends one: signup, join's share link, and
 *  (CVL-570) Forgot password for an unconfirmed address. One key, `signup:email-hour:<address>`. */
export const SIGNUP_MAILS_PER_EMAIL_PER_HOUR = 5;

/** CVL-990: the sign-up door's hourly budget of these mails for every address together. The per-address and per-sender
 *  limits do not hold against someone rotating both; this one does. One key, `signup:door-hour`.
 *  ponytail: one number for the whole door, so a flood that reaches it also stops real sign-ups until the hour ends
 *  (they are told "check your inbox" and get nothing). Raise it, or key it by network, when real sign-ups come near it. */
export const SIGNUP_MAILS_PER_HOUR = 30;

// Signup's verify mail, shared with the invite join's share-link path (CVL-462 row 2) and Forgot password
// (resendSignupLink), so every door sends the same link the same way. Moved here unchanged from app/api/auth/signup/route.ts.

/**
 * Issue the one-time link and mail it. A send failure is logged and swallowed:
 * the account exists, the row exists, and a mail provider having a bad morning
 * must not turn into a 500 that tells the caller their address is special.
 */
export async function issueAndSend(
  driver: PgDriver,
  userId: string,
  email: string,
  timezone: string | null,
  inviteToken: string | null,
  /** CVL-587: a ?promo= code and the affiliate's code from the sign-up browser, ridden to verify on the pending row. */
  carried: { promoCode?: string | null; affiliateCode?: string | null; keepPendingCodes?: boolean } = {},
): Promise<void> {
  const issued = await createEmailVerification(driver, { userId, email, timezone, inviteToken, ...carried });
  // The link points at the API route, which only redirects to the dashboard's
  // "Choose your password" screen. See the route's own header for why its GET
  // spends nothing.
  const verifyUrl = `${appOrigin()}/api/auth/verify?token=${issued.token}`;
  const rendered = renderVerifyEmail({ verifyUrl });
  const result = await getTransactionalEmailProvider().send({
    to: email,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
  });
  if (!result.ok) {
    // The token, and therefore the link, is NEVER logged.
    console.error(`verification email not sent to ${email}: ${result.error}`);
    // MVP launch S9: an alarm, not only a log line — "check your inbox" with
    // nothing in it otherwise reads to the owner as "they never signed up".
    // The address stays out of it, as it stays out of every capture.
    await captureAndSend('web', new Error(`verification email not sent: ${result.error}`), { lane: 'verify_email' });
  }
}

/**
 * CVL-570 (review of #1758): the sign-up link sent again to an account that has not opened one, from Forgot password.
 * It carries NO invite and no timezone from the pending link (Tier 2 F-01): anyone can sign up an address with their own
 * invite token and timezone, and carrying them would seat the address's owner in that workspace. An invitee still has
 * the invite mail's own link. It counts against the shared hourly budget above. Never throws.
 * CVL-587 (review of #1842 r2): the ?promo= and affiliate codes the pending link holds ride on (keepPendingCodes):
 * anyone can ask for an address's link again here, and that must neither strip them nor drop the owner's promised
 * promo; this request carries no codes of its own.
 */
/**
 * CVL-704: the reset link for a confirmed account, made by the auth provider and mailed through our sender, as sign-up
 * links already are: our per-IP and per-mailbox limits only, no shared project hour to drain. A link that could not be
 * made or a mail that did not go is an alarm (lane reset_mail), never said to the asker, who was answered already. The
 * link is never logged, and neither is the address. Never throws.
 */
export async function sendRecoveryLink(email: string): Promise<'sent' | 'no_link' | 'send_failed'> {
  const link = await getAuthProvider().generateRecoveryLink(email).catch(() => null);
  if (!link) {
    await captureAndSend('web', new Error('password reset not sent: no recovery link'), { lane: 'reset_mail' });
    return 'no_link';
  }
  const rendered = renderResetEmail({ resetUrl: link });
  const result = await getTransactionalEmailProvider().send({ to: email, subject: rendered.subject, text: rendered.text, html: rendered.html });
  if (!result.ok) {
    await captureAndSend('web', new Error(`password reset email not sent: ${result.error}`), { lane: 'reset_mail' });
    return 'send_failed';
  }
  // CVL-704: what happened, for the route's trace line (the route logs the word, never the link).
  return 'sent';
}

export async function resendSignupLink(driver: PgDriver, userId: string, email: string): Promise<'limited' | 'issued'> {
  const hour = await sharedWindowLimit(`signup:email-hour:${mailboxKey(email)}`, SIGNUP_MAILS_PER_EMAIL_PER_HOUR, 60 * 60);
  // CVL-704 (review of #2382): said to the reset route's trace line, so a limited no-op is not read as a resend.
  if (!hour.ok) return 'limited';
  await issueAndSend(driver, userId, email, null, null, { keepPendingCodes: true });
  return 'issued';
}
