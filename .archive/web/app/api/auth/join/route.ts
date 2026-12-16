import { claimInvite, findAuthAccountByEmail, getDb, lookupInvite } from '@convertlyft/db';
import { clearLegacyAccountCookieHeader, sessionCookieHeaders } from '../../../../lib/account';
import { getAuthProvider, passwordRefusal } from '../../../../lib/auth-provider';
import { clientIp, mailboxKey, sharedRateLimit, sharedWindowLimit } from '../../../../lib/rate-limit';
import { assertSameOrigin } from '../../../../lib/same-origin';
import { SIGNUP_MAILS_PER_EMAIL_PER_HOUR, issueAndSend } from '../../../../lib/verification-mail';

/** Per-minute ceiling by IP. No per-address ceiling: the request names no
 *  address — the invite does — and a token is 256 bits, not a guessable thing. */
const MAX_JOINS_PER_IP = 10;
/** Verify emails a copied invite link may send to one address per minute — signup's own ceiling and key. */
const MAX_SHARE_MAILS_PER_EMAIL = 5;
const TOKEN_MAX = 200;

/**
 * POST /api/auth/join — a brand-new invitee sets a password on the invite page
 * and is in. Body: { token, password }. With the inviter's copyable (share)
 * link instead of the emailed one, the address is verified first (202, below).
 *
 * WHY THE EMAILED LINK NEEDS NO VERIFICATION EMAIL. Signup mails a link because
 * nothing else proves the person owns the address they typed. The EMAILED invite
 * link already has: it was mailed to exactly one address, the table holds only a
 * hash of its token, and it is never shown to the inviter. Opening it IS the
 * proof. The inviter's COPYABLE link is a different token (CVL-462 row 2, owner
 * decision A): the inviter holds it, so it proves nothing, and a join with it
 * creates the account unconfirmed and sends the normal verify email instead. A second email would prove the same mailbox twice, and it cost
 * an invitee two emails, a password typed twice and a landing page that said
 * nothing (2026-09-20).
 *
 * THE ADDRESS COMES FROM THE INVITE, NEVER FROM THE BODY. There is no `email`
 * field to lie in. The account this makes or adopts is for the address the
 * owner invited, and the seat is claimed under the same (token, address) rule
 * every other door uses (`claimInvite`, CVL-25/H2).
 *
 * THE ONE THING THIS DOOR MUST NEVER DO is set a password on a CONFIRMED
 * account. A forwarded invite email would then be an account takeover. That
 * address signs in instead — `/api/auth/login` with `invite_token` — and this
 * route answers 409. Telling the caller "this address has an account" is not
 * the enumeration signup refuses to do: the only caller who can ask holds a
 * link that was mailed to that address.
 *
 * AN UNCONFIRMED ROW IS ADOPTED, PASSWORD REPLACED — by the emailed link only;
 * the copyable link never adopts one (it answers 409 unconfirmed_account). Anybody can sign up as any
 * address; until the link is opened that row is a claim nobody has backed.
 * Confirming it while keeping its password would give whoever typed it a
 * working account on the invitee's address, so the password is replaced in the
 * same write that confirms it.
 */
export async function POST(req: Request): Promise<Response> {
  // Sets the account cookie, so the login-CSRF rule applies (CVL-25 / M5).
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  let body: { token?: unknown; password?: unknown };
  try {
    body = (await req.json()) as typeof body;
    // CVL-612 P-05: JSON that is not an object (`null`, a number) is no body either: a 400, never a 500.
    if (!body || typeof body !== 'object') throw new TypeError('not an object');
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  const token = typeof body.token === 'string' ? body.token.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (token.length === 0 || token.length > TOKEN_MAX) {
    return Response.json({ error: 'bad_token' }, { status: 400 });
  }
  // H11: 10-72 characters and not a known-leaked password, checked before anything is spent.
  const refusedPassword = await passwordRefusal(password);
  if (refusedPassword) return refusedPassword;

  const limit = await sharedRateLimit(`join:ip:${clientIp(req)}`, MAX_JOINS_PER_IP);
  if (!limit.ok) {
    return Response.json(
      { error: 'too many requests' },
      { status: 429, headers: { 'retry-after': String(limit.retryAfter) } },
    );
  }

  const driver = (await getDb()).rawDriver();
  const card = await lookupInvite(driver, token);
  if (!card) return Response.json({ error: 'no_such_invite' }, { status: 404 });
  if (card.status === 'expired') return Response.json({ error: 'expired' }, { status: 410 });

  const email = card.email.trim().toLowerCase();
  const provider = getAuthProvider();
  const existing = await findAuthAccountByEmail(driver, email);
  if (existing?.emailConfirmedAt) {
    return Response.json({ error: 'account_exists' }, { status: 409 });
  }

  // CVL-462 row 2 (CF-01, owner decision A): THE INVITER'S COPYABLE LINK IS NOT MAILBOX PROOF. The
  // inviter holds it, so a join with it confirms nothing and seats nobody: the account is created
  // UNCONFIRMED (an existing unconfirmed one is never adopted — its password stays unset), and the normal
  // verify email goes to the invited address carrying this invite. The password is set, and the seat
  // claimed, by whoever presses that emailed link (app/api/auth/verify). No cookie here.
  if (card.via === 'share') {
    // An account already waiting on its own verify link keeps it: issuing one here would spend that link
    // and send one that seats them in this workspace instead of making their own (review, 2026-10-23).
    // The invite's emailed link still works for them, and adopts the row as it always has.
    if (existing) return Response.json({ error: 'unconfirmed_account', email }, { status: 409 });
    // The link is made to be pasted around, so the invitee's inbox is capped per address as signup's is.
    const perAddress = await sharedRateLimit(`signup:email:${mailboxKey(email)}`, MAX_SHARE_MAILS_PER_EMAIL);
    if (!perAddress.ok) return Response.json({ status: 'verification_sent', email }, { status: 202 });
    // CVL-462 row 15: the same hourly budget as signup's, so the two doors share one.
    const perHour = await sharedWindowLimit(`signup:email-hour:${mailboxKey(email)}`, SIGNUP_MAILS_PER_EMAIL_PER_HOUR, 60 * 60);
    if (!perHour.ok) return Response.json({ status: 'verification_sent', email }, { status: 202 });
    const created = await provider.createUnverifiedUser(email, password);
    if (!created.ok) {
      // 409: created by a concurrent request a moment ago — that one sent the email.
      if (created.status === 409) return Response.json({ status: 'verification_sent', email }, { status: 202 });
      console.error('join (share link) could not create the account:', created.error);
      return Response.json({ error: 'could not finish creating the account' }, { status: 502 });
    }
    await issueAndSend(driver, created.userId, email, null, token);
    return Response.json({ status: 'verification_sent', email }, { status: 202 });
  }

  let session;
  if (existing) {
    if (!(await provider.adoptUnverifiedUser(existing.id, password))) {
      console.error(`join could not adopt the unconfirmed account for ${email}`);
      return Response.json({ error: 'could not finish creating the account' }, { status: 502 });
    }
    session = await provider.signIn(email, password);
  } else {
    session = await provider.signUp(email, password);
    if (!session.ok && session.status === 409) {
      // The provider answers 409 for two different facts. "Already exists" is
      // a lost race with another request for this address — same as above. The
      // other is its password policy refusing this password, and calling THAT
      // "you have an account" would send a new person to a sign-in they cannot
      // pass.
      if (/already exists/.test(session.error)) {
        return Response.json({ error: 'account_exists' }, { status: 409 });
      }
      return Response.json({ errors: [{ field: 'password', message: 'was not accepted — try a longer one' }] }, { status: 400 });
    }
  }
  if (!session.ok) {
    console.error('join could not create the account:', session.error);
    return Response.json({ error: 'could not finish creating the account' }, { status: 502 });
  }

  const claimed = await claimInvite(driver, session.userId, session.email, token);
  if (!claimed.ok) {
    // The invite was cancelled or lapsed between the lookup and here. The
    // account exists, confirmed and seatless — which login refuses a cookie to,
    // so no cookie here either. A fresh invite is claimed by signing in.
    return Response.json(
      { error: claimed.reason === 'expired' ? 'expired' : 'no_such_invite' },
      { status: claimed.reason === 'expired' ? 410 : 404 },
    );
  }

  return Response.json(
    { workspace_id: claimed.workspaceId },
    // CVL-618: both cookies, 30 days each, as login sets them.
    { status: 200, headers: [...sessionCookieHeaders(session.accessToken, session.refreshToken).map((c): [string, string] => ['set-cookie', c]), ['set-cookie', clearLegacyAccountCookieHeader()]] },
  );
}
