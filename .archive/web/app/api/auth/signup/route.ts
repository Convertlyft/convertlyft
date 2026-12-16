import {
  affiliateCodeFrom,
  anonymousIdFrom,
  findAuthAccountByEmail,
  getDb,
  isEmail,
  normalizeTimezone,
  sessionIdFrom,
  EMAIL_ERROR,
} from '@convertlyft/db';
import { randomBytes } from 'node:crypto';
import { captureAndSend } from '@convertlyft/db/server-errors';
import { afterResponse } from '../../../../lib/after-response';
import { captchaRefusal, turnstileConfig, verifyTurnstile } from '../../../../lib/turnstile';
import { getAuthProvider } from '../../../../lib/auth-provider';
import { SIGNUP_MAILS_PER_EMAIL_PER_HOUR, SIGNUP_MAILS_PER_HOUR, issueAndSend } from '../../../../lib/verification-mail';
import { clientIp, mailboxKey, sharedRateLimit, sharedWindowLimit } from '../../../../lib/rate-limit';
import { assertSameOrigin } from '../../../../lib/same-origin';

/** Per-minute ceilings on account creation, by IP and by the address being
 *  claimed (CVL-25 / M3). Credentials are proxied server-side, so the upstream
 *  sees OUR egress IP and Supabase-side throttling protects nobody. Both
 *  ceilings survive open signup; what changed is how the second one REFUSES —
 *  see below. */
const MAX_SIGNUPS_PER_IP = 10;
const MAX_SIGNUPS_PER_EMAIL = 5;
const INVITE_TOKEN_MAX = 200;
/** CVL-990: the hour (since the epoch) in which this instance last raised the cap's alarm. One an hour from an
 *  instance, so a flood past the cap is not a flood of alarms. ponytail: per instance, so N warm instances can raise N. */
let capAlarmedHour = -1;

/**
 * POST /api/auth/signup — OPEN self-serve signup (D5, DESIGN.md §7.3).
 * Body: { email, timezone }. CVL-570 (owner 2026-10-29): no password here; it is asked once, on the link page.
 *
 * WHAT CHANGED, AND WHAT DID NOT.
 *
 * The two invite doors are gone. `INVITE_CODES` and the per-address
 * `invite_token` both required something that had to be handed out, which is
 * the opposite of a free tier; §7.3 says anyone in the world can get in and
 * that it should be a deliberate choice rather than an accident. This is the
 * deliberate choice.
 *
 * THE GUARD THAT REPLACES THEM IS NOT A GATE, IT IS AN ORDER OF OPERATIONS:
 *
 *   signup -> verification required -> workspace + keys created -> install
 *
 * The account may exist unverified. The workspace may not. So this route
 * creates the `auth.users` row, mails one link, and **sets no cookie and
 * creates no workspace**. Both of those happen behind the link, which is the
 * only thing here that proves the person owns the address.
 *
 * That is what keeps `staging/api/_lib/gate.mjs:73-77` (`gateSignIn`) intact
 * rather than weakened. Its rule — no cookie for anyone who is neither
 * OWNER_EMAIL nor already in `workspace_members` — is unchanged, and this route
 * is now the FIRST thing in the product that obeys it: it used to mint a cookie
 * for an account with no membership at all, which was the one path in the
 * system that contradicted the door. Open signup is the moment that had to
 * stop, not the moment the door had to move.
 *
 * ---- The anti-oracle, which is the same property as before -----------------
 *
 * The old route deliberately answered 403 identically for an invited and an
 * uninvited address, so nobody could ask it "has this person been invited?".
 * Open signup removes that question and creates two new ones, and both are
 * closed the same way — by answering 202 with one body no matter what happened:
 *
 *  - "Is this address already registered?" A 409 here would enumerate every
 *    customer this product has, for free, from anywhere.
 *  - "Has anybody been trying this address?" The per-EMAIL ceiling is what
 *    would answer that, so it does not refuse with a 429 and a `retry-after`;
 *    it refuses by DOING NOTHING and returning the ordinary 202.
 *
 * The per-IP ceiling still answers a plain 429, because it is a statement about
 * the CALLER and reveals nothing about any address.
 *
 * A 400 for a malformed address is not part of this: it is a fact about the
 * request body, true before any lookup. (CVL-570: no password is read here.)
 */
export async function POST(req: Request): Promise<Response> {
  // Kept from the invite-gated version even though this route no longer sets a
  // cookie: a cross-site POST here can still burn somebody's address and mail
  // them a link they did not ask for (CVL-25 / M5's rule).
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  let body: {
    email?: unknown;
    timezone?: unknown;
    invite_token?: unknown;
    promo?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
    // CVL-612 P-05: JSON that is not an object (`null`, a number) is no body either: a 400, never a 500.
    if (!body || typeof body !== 'object') throw new TypeError('not an object');
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  // NOT A DOOR ANY MORE — the door is open. It is carried because an invited
  // teammate arriving on an owner's link is being sent to a SEAT, and if it were
  // dropped here they would be provisioned a workspace of their own instead. It
  // is validated at CLAIM time (the token must have been written for this exact
  // address), never here, so an arbitrary string costs nothing and proves
  // nothing. `invite_code` is deliberately not read at all.
  // Bounded as join's TOKEN_MAX (Tier 2 on #1758): a longer string is no token we issued, so it is not stored.
  const rawInvite = typeof body.invite_token === 'string' ? body.invite_token.trim() : '';
  const inviteToken = rawInvite.length <= INVITE_TOKEN_MAX ? rawInvite : '';

  if (!isEmail(email)) {
    return Response.json(
      { errors: [{ field: 'email', message: EMAIL_ERROR }] },
      { status: 400 },
    );
  }
  // CVL-570 (owner 2026-10-29): the password is asked once, on the link page, where the person holding the link
  // sets it (app/api/auth/verify adoptUnverifiedUser; H11's rule is checked there). A typed one is not read: it was
  // never trusted (settleSignup below), so the unconfirmed account holds a random one nobody knows.
  // One of each character class too, should the provider's password rules ever require them (review of #1758).
  const password = `${randomBytes(32).toString('base64url')}aA1!`;

  // D21 — the browser's IANA zone, captured HERE because after signup the
  // moment is gone. Anything the runtime cannot resolve is discarded rather
  // than stored, so a junk value and an absent one are the same null; the
  // workspace column then honestly reads "never captured".
  const timezone = normalizeTimezone(body.timezone);
  // CVL-587: what the email door used to drop. A ?promo= code (the shape the OAuth doors park, oauth.mjs isPromoCode;
  // the one validator judges it at verify) and the affiliate the sign-up browser came from, both ridden to the link on
  // the pending row, because the link may be opened on another device.
  const promo = typeof body.promo === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{2,38}[A-Za-z0-9]$/.test(body.promo) ? body.promo : null;
  // CVL-879: and the sign-up browser's visitor and open visit, for the same reason (the sign-up conversion at verify).
  const cookie = req.headers.get('cookie');
  const carried = { promoCode: promo, affiliateCode: affiliateCodeFrom(cookie), anonymousId: anonymousIdFrom(cookie), sessionId: sessionIdFrom(cookie) };

  const ipLimit = await sharedRateLimit(`signup:ip:${clientIp(req)}`, MAX_SIGNUPS_PER_IP);
  if (!ipLimit.ok) {
    return Response.json(
      { error: 'too many requests' },
      { status: 429, headers: { 'retry-after': String(ipLimit.retryAfter) } },
    );
  }

  // H10: once Turnstile keys are set, a sign-up carries a token Cloudflare accepts.
  const turnstile = turnstileConfig();
  // CVL-990: production without both keys is shut, as staging/api/scan-email.mjs is. Off only where there is no
  // production to protect (a preview, a laptop).
  if (!turnstile && process.env.VERCEL_ENV === 'production') {
    console.error('[cvl-signup] TURNSTILE_SECRET_KEY or TURNSTILE_SITE_KEY is not set: the door is shut');
    return Response.json({ error: 'sign-up is not available just now', code: 'signup_unavailable' }, { status: 503 });
  }
  const captchaToken = typeof (body as { captcha_token?: unknown }).captcha_token === 'string' ? String((body as { captcha_token?: unknown }).captcha_token) : '';
  if (turnstile && !(await verifyTurnstile(turnstile, captchaToken, clientIp(req)))) return captchaRefusal(turnstile);

  // ONE BODY FOR EVERY OUTCOME BELOW — literally one, with no field that can
  // vary between branches. It does NOT echo the address: the caller already
  // knows what they typed, so echoing adds nothing, and it was the only value
  // in here capable of making two refusals distinguishable by accident.
  const accept = (): Response =>
    Response.json({ status: 'verification_sent' }, { status: 202 });

  const emailLimit = await sharedRateLimit(`signup:email:${mailboxKey(email)}`, MAX_SIGNUPS_PER_EMAIL);
  if (!emailLimit.ok) return accept();
  // CVL-400: the per-minute ceiling alone let one address be sent 300 links an hour; capped like a reset.
  const emailHour = await sharedWindowLimit(`signup:email-hour:${mailboxKey(email)}`, SIGNUP_MAILS_PER_EMAIL_PER_HOUR, 60 * 60);
  if (!emailHour.ok) return accept();
  // CVL-990: every address together. Checked last, so a request another limit already answered does not use it up.
  const doorHour = await sharedWindowLimit('signup:door-hour', SIGNUP_MAILS_PER_HOUR, 60 * 60);
  if (!doorHour.ok) {
    if (doorHour.unavailable) {
      console.warn('[cvl-signup] the mail counter is unavailable: answered as usual, nothing sent');
      return accept();
    }
    console.warn('[cvl-signup] the hourly cap on verification mails is reached: answered as usual, nothing sent');
    // Past the cap a real sign-up is told "check your inbox" and gets nothing, so the trip is raised: once an hour,
    // and after the answer, so this answer takes no longer than any other.
    const hour = Math.floor(Date.now() / 3_600_000);
    if (hour !== capAlarmedHour) {
      capAlarmedHour = hour;
      await afterResponse(() => captureAndSend('web', new Error(`sign-up mail cap reached: ${SIGNUP_MAILS_PER_HOUR} an hour; sign-ups get no verification mail until the hour ends`), { lane: 'signup_mail_cap' }));
    }
    return accept();
  }

  // H13 (SPEED-SCALE-BUILD): everything that depends on whether the address is
  // known — the lookup, the account write, the email — runs after the answer,
  // so a known address and a new one answer in the same time.
  await afterResponse(() => settleSignup(email, password, timezone, inviteToken, carried));
  return accept();
}

/** The part of signup whose cost depends on the address. Never throws to the caller. */
async function settleSignup(
  email: string,
  password: string,
  timezone: string | null,
  inviteToken: string,
  carried: { promoCode: string | null; affiliateCode: string | null; anonymousId: string | null; sessionId: string | null },
): Promise<void> {
  const driver = (await getDb()).rawDriver();
  const existing = await findAuthAccountByEmail(driver, email);

  if (existing) {
    // Already CONFIRMED: do nothing at all. Nothing in this request is checked
    // against the account or written to it — a stranger who guesses an
    // address must not be able to touch the account behind it. They also get no
    // email, which is a real cost: somebody who forgot they had an account sees
    // "check your inbox" and nothing arrives. That is the accepted price of not
    // enumerating customers, and the "you already have an account" mail is a
    // listed §10a template that closes it properly.
    if (existing.emailConfirmedAt) return;

    // Still UNCONFIRMED: send the link again. This is the resend button, not an
    // oracle — the response is identical either way, and re-issuing spends the
    // previous link, so no second working credential is left in an inbox.
    //
    // The row's password is a random one nobody knows (CVL-570): the password
    // is set at confirmation, by the person holding the link
    // (app/api/auth/verify), and that write replaces it.
    //
    // Only THIS request's invite and timezone go on the new link, never the
    // pending link's (CVL-570, Tier 2 F-01 on #1758): anyone can sign up an
    // address with their own invite token, and carrying it would seat the
    // address's owner in that workspace on their own later sign-up.
    // CVL-587 (review of #1842, H1 and r2): and never this request's affiliate cookie either, for the same reason: the
    // link it replaces keeps its own codes. Its ?promo= rides only when that link holds none.
    await issueAndSend(driver, existing.id, email, timezone, inviteToken || null, { keepPendingCodes: true, promoCode: carried.promoCode });
    return;
  }

  const created = await getAuthProvider().createUnverifiedUser(email, password);
  if (!created.ok) {
    // 409 means the address was taken between the SELECT above and this call —
    // two simultaneous signups for one address. It is the same fact the branch
    // above handles, so it gets the same answer rather than a status that would
    // tell the loser which race they lost.
    if (created.status === 409) return;
    // Anything else is OUR failure. The answer has already gone (H13), so it is
    // logged and alarmed; the person sees no email and can sign up again.
    console.error('signup could not create the account:', created.error);
    await captureAndSend('web', new Error(`signup could not create the account: ${created.error}`), { lane: 'signup_create' });
    return;
  }

  await issueAndSend(driver, created.userId, created.email, timezone, inviteToken || null, carried);
}
