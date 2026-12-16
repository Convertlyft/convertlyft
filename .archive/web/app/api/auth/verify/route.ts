import {
  DEFAULT_WORKSPACE_NAME,
  claimPendingInvites,
  consumeEmailVerification,
  getDb,
  provisionWorkspace,
  restoreEmailVerification,
  newerEmailVerificationExists,
  peekEmailVerification,
  pendingInviteOf,
  type ConsumedVerification,
  anonymousIdFrom,
  sendSignupConversion,
  sessionIdFrom,
  affiliateToolFor,
  onSignedUp,
  redeemPromo,
} from '@convertlyft/db';
import { sendWelcomeEmail } from '@convertlyft/db/lifecycle-email-send';
import { captureAndSend } from '@convertlyft/db/server-errors';
import { afterResponse } from '../../../../lib/after-response';
import { appOrigin, getAuthProvider, passwordRefusal } from '../../../../lib/auth-provider';
import { clientIp, recordSignInFailure, sharedRateLimit, signInLock } from '../../../../lib/rate-limit';

/**
 * /api/auth/verify — where open signup becomes an account with somewhere to be
 * (D5, DESIGN.md §7.3).
 *
 * THE ORDER THIS ROUTE ENFORCES:
 *
 *   signup -> **verification required** -> workspace + keys created -> install
 *
 * Everything before this point is inert. The `auth.users` row exists, holds no
 * membership, and therefore cannot obtain a cookie from any door in the system.
 * Following the link is the only proof we ever get that the person owns the
 * address, and it buys exactly one thing: a workspace, with them as its owner.
 *
 * ---- IT MINTS NO COOKIE, AND THAT IS A DECISION -----------------------------
 *
 * §7.3 says "straight into install", which reads like a session should come out
 * of here. It does not, for two reasons.
 *
 * First, it does not need to: the POST now carries the password the person is
 * choosing (see below), so the page that called it signs in straight after,
 * through `/api/auth/login` — the one door that applies the login gate. A
 * second cookie-minting path here would be a copy of that door to keep in step.
 *
 * Second, and this is the real reason: a session minted by "confirm your email"
 * would be a magic-link login, and this product does not have one. Holding the
 * inbox lets a person set the password — exactly what a reset link already
 * allows — and nothing more. So the person signs in once, with the password
 * they just chose, and the sign-in succeeds because
 * they now hold the membership row that `gateSignIn` and the login gate both
 * test for. One form, and no new way into an account.
 *
 * ---- THE PASSWORD IS CHOSEN HERE, NOT AT SIGNUP -----------------------------
 *
 * Since CVL-570 sign-up takes no password at all: the unconfirmed row holds a
 * random one nobody knows. (Before, a typed sign-up password was stored but
 * never trusted: whoever signed the address up first may be a stranger.) The
 * person who holds the link proves the inbox and sets the password in the same
 * press (`adoptUnverifiedUser`), replacing the placeholder.
 *
 * ---- The GET spends nothing --------------------------------------------------
 *
 * The emailed link is a GET, and it now only redirects to the SPA's "Choose
 * your password" screen with the token in the FRAGMENT, which the browser
 * never sends to a server. That also retires the hazard this header used to
 * carry: link scanners and corporate mail proxies fetch URLs in messages, and
 * a scanner's fetch used to spend the token before the person clicked. A fetch
 * now changes nothing; only the POST below, made on a press with a password,
 * consumes the token.
 */

const TOKEN_MAX = 200;

/**
 * Per-minute ceiling, by IP. NOT because the token is guessable — 64 hex
 * characters is 2^256 and nothing is brute-forcing that — but because this is
 * an unauthenticated endpoint that performs a WRITE, which is the one case
 * `lib/rate-limit.ts`'s own header names. Every other unauthenticated route in
 * this app carries one; a reviewer finding this one without would have to ask
 * why, and the answer would have to be good.
 *
 * Generous, because a person legitimately clicking a link in an email does it
 * once. Anything near this ceiling is a machine.
 */
const MAX_VERIFY_ATTEMPTS_PER_IP = 30;

interface VerifyOutcome {
  status: 200 | 400 | 503;
  body: Record<string, unknown>;
}

async function verifyToken(rawToken: unknown, password: string, cookieHeader: string | null = null, join = false): Promise<VerifyOutcome> {
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  // Length-capped before it reaches a query: the value is hashed, so a huge
  // string costs a hash rather than a scan, but there is no reason to accept it.
  if (token.length === 0 || token.length > TOKEN_MAX) return refusal();

  const db = await getDb();
  const consumed = await consumeEmailVerification(db.rawDriver(), token);
  // ONE REFUSAL FOR ALL FOUR CASES — expired, already used, never issued,
  // malformed. `consumeEmailVerification` deliberately returns one shape for
  // them, and the sentence here must not put the difference back.
  if (!consumed.ok) return refusal();

  // CVL-400 review: the link goes back on ANY end short of a finished press — a refused password, a
  // failed provisioning, or a throw part-way — not only on the paths written out below. Put back
  // only while unexpired and still the newest link (restoreEmailVerification).
  // Once the workspace exists the press has done its work: a throw after that (the welcome mail,
  // the conversion) never revives the spent link.
  let out: VerifyOutcome | null = null;
  const progress = { committed: false };
  try {
    out = await finishVerify(db, consumed, token, password, cookieHeader, progress, join);
  } finally {
    if (out?.status !== 200 && !progress.committed) {
      const back = await restoreEmailVerification(db.rawDriver(), token).catch((e: unknown) => {
        console.error('verify link could not be put back:', e);
        return 0;
      });
      if (out?.status === 503 && back === 0) {
        // Not put back: a newer link (a resend) supersedes this one, or it expired.
        const newer = await newerEmailVerificationExists(db.rawDriver(), token).catch(() => false);
        out = { status: 503, body: { error: newer ? LINK_SUPERSEDED : LINK_GONE } };
      }
    }
  }
  return out as VerifyOutcome;
}

const LINK_GONE = 'We could not finish setting up your account, and this link no longer works. Please contact us so we can finish it.';
// The newer row may be a link whose mail failed (signup keeps the row on a send failure): a way out stays.
const LINK_SUPERSEDED = "This link was replaced by a newer one. Press the newest link in your inbox. If you don't have it, contact us.";

async function finishVerify(
  db: Awaited<ReturnType<typeof getDb>>,
  consumed: Extract<ConsumedVerification, { ok: true }>,
  token: string,
  password: string,
  cookieHeader: string | null,
  progress: { committed: boolean },
  /** CVL-612 P-01: the press says to take the invite's seat (the page sends it only after showing where). */
  join = false,
): Promise<VerifyOutcome> {

  // Set the password AND stamp the address, in one write, BEFORE provisioning:
  // if provisioning then fails, the account is confirmed and workspace-less,
  // which is the state a resent link repairs. The other order leaves a
  // workspace whose owner's address is still unproved. The password is the one
  // typed on the press, never the row's — see this file's header.
  // CVL-400: a link put back after a failed provisioning finds the account already confirmed, and the
  // adopter refuses it. The press then proves itself as a sign-in does — the password set on the first
  // press, under sign-in's own lock — so holding the spent link alone never sets a password or reaches
  // the workspace. A wrong password puts the link back for its owner.
  let marked = await getAuthProvider().adoptUnverifiedUser(consumed.userId, password);
  if (!marked) {
    const failKey = `login:fail:${consumed.email.trim().toLowerCase()}`;
    const signed = (await signInLock(failKey)).ok ? await getAuthProvider().signIn(consumed.email, password).catch(() => null) : null;
    marked = signed?.ok === true && signed.userId === consumed.userId;
    if (!marked && signed && !signed.ok && signed.status === 401) await recordSignInFailure(failKey);
  }
  if (!marked) {
    console.error(`could not mark ${consumed.email} confirmed with the auth provider`);
    return refusal();
  }

  // H4 (SPEED-SCALE-BUILD): the OWNER_EMAIL cutover seeding that ran here is
  // retired. Verification binds no seats by address; the owner holds the seats
  // already given out, and new ones come by invite like anyone else's.

  // THE SEAT COMES BEFORE THE NEW WORKSPACE. An invited teammate followed an
  // owner's link, and the claim is re-keyed onto that link's TOKEN (CVL-25/H2),
  // never onto the address alone — so merely knowing somebody's address earns
  // nothing here. The token rode the pending row from signup because by now the
  // link is gone. Best-effort, like login's: a claim failure must not cost an
  // address its verification, and the invite stays pending for the next
  // sign-in.
  //
  // It runs BEFORE provisioning because `provisionWorkspace` skips an account
  // that already has somewhere to be. Claiming afterwards would hand a
  // read-only teammate an owner workspace of their own as well, which is two
  // places, one of which nobody sent them to.
  let joined: string[] = [];
  // CVL-612 P-01 (review of #1881): ONLY when the press says so (`join: true`). The link page sends it only after it
  // showed the workspace and who invited, and "Make my own workspace instead" was left unticked; a press before the
  // page could say it, after a failed read, or from anything else seats nobody. The invite then stays pending, and the
  // invite mail's own link still seats a real invitee.
  if (join) {
    try {
      joined = await claimPendingInvites(
        db.rawDriver(),
        consumed.userId,
        consumed.email,
        consumed.inviteToken,
      );
    } catch (error) {
      console.error('invite claim failed (retried on next sign-in):', error);
    }
  }

  // CVL-400 (owner 2026-10-21): the address is confirmed by now, so a provisioning failure used to
  // leave an account that sign-in refuses and signup ignores. The link goes back instead, and the
  // same press finishes it (confirming again is harmless).
  let workspace: Awaited<ReturnType<typeof provisionWorkspace>>;
  try {
    workspace = await provisionWorkspace(db.rawDriver(), {
      userId: consumed.userId,
      // D21 — the zone the BROWSER AT SIGNUP reported, carried on the pending row
      // rather than re-read here: this request may well be a different device
      // (a phone, hours later) in a different zone from the one the shop runs on.
      timezone: consumed.timezone,
    });
  } catch (error) {
    console.error('workspace not created at verify (the link is put back):', error);
    return { status: 503, body: { error: 'We could not finish setting up your account. Press the same link again in a minute.' } };
  }
  progress.committed = true;

  // The welcome mail (DESIGN.md §10a), and the two conditions on it.
  //
  // ONLY WHEN `created`. An invited teammate who verifies took a SEAT on
  // somebody else's workspace — `provisionWorkspace` made nothing, and the two
  // key fields are empty strings rather than keys. Mailing them "here is your
  // key, go and install the tag" would be wrong twice over: it is not their
  // workspace to install on, and the key would be `''`.
  //
  // ONLY ONCE, WITHOUT A LEDGER. The trigger is `consumeEmailVerification`,
  // which is single-use, so this line can run at most once per issued link.
  // That is the property none of §10a's other lifecycle triggers has, and it is
  // why this is the one that could be wired in this phase.
  //
  // BEST-EFFORT, like every other side effect in this route: a mail provider
  // having a bad morning must not cost an address its verification or lose a
  // workspace that has already been created.
  let promoStatus: string | null = null;
  if (workspace.created) {
    try {
      const sent = await sendWelcomeEmail({
        to: consumed.email,
        origin: appOrigin(),
        workspaceId: workspace.workspace_id,
        userId: consumed.userId,
        workspaceName: DEFAULT_WORKSPACE_NAME,
        publicKey: workspace.public_key,
      });
      // The address is logged, the key never is — same rule as signup's send.
      if (!sent.ok) {
        console.error(`welcome email not sent to ${consumed.email}: ${sent.error}`);
        await captureAndSend('web', new Error(`welcome email not sent: ${sent.error}`), { lane: 'welcome_email' });
      }
    } catch (error) {
      console.error('welcome email threw (verification stands):', error);
      await captureAndSend('web', error, { lane: 'welcome_email' });
    }
    // The dogfood funnel's conversion (signup-conversion.ts): a new account of
    // its own, never a teammate's seat. Never throws; no key sends nothing.
    // CVL-400: wrapped like the welcome mail — a throw here must not cost the 200 that carries the
    // one-time secret key (the workspace exists; the press is done).
    // GRW-2: in the visit the tag has open; a sign-up that is not counted is loud: ingest refused
    // anywhere, no key in production only (staging and previews carry none by design; the same
    // VERCEL_ENV rule as staging/api/_lib/sinks.mjs isProduction, which this tree cannot import).
    // CVL-879: the sign-up browser's visitor and visit, carried on the link, come first (the link is often opened in
    // another browser); a pending row without them (an older link, a sign-up browser with no tag) reads this one's.
    // A link opened on another device with neither: it counts, outside any visit.
    // After the carried visit's 30 minutes, the same browser (its visitor is the carried one) counts in the visit it
    // has open now, as before the carried ids (BL LOW on #2475); another browser's visit never.
    const cookieVisitor = anonymousIdFrom(cookieHeader);
    const who = consumed.anonymousId
      ? { anonymousId: consumed.anonymousId, sessionId: consumed.sessionId ?? (cookieVisitor === consumed.anonymousId ? sessionIdFrom(cookieHeader) : null) }
      : { anonymousId: cookieVisitor, sessionId: sessionIdFrom(cookieHeader) };
    try {
      const counted = await sendSignupConversion({
        env: process.env,
        origin: appOrigin(),
        userId: consumed.userId,
        ...who,
        provider: 'email',
        db: db.rawDriver(),
      });
      if (counted === 'failed' || (counted === 'no_key' && process.env.VERCEL_ENV === 'production')) {
        await captureAndSend('web', new Error(`signup conversion not recorded: ${counted}`), { lane: 'signup_conversion' });
      }
    } catch (error) {
      console.error('signup conversion threw (verification stands):', error);
    }
    // CVL-587: the one sign-up module the OAuth doors call too: the attribution row (provider 'email'), the ?promo=
    // code the sign-up page promised, and the affiliate the sign-up browser came from (carried on the pending row,
    // or this browser's cookie). Each step fails alone; the verification stands. The affiliate tool is told after the
    // answer (review of #1842, M4), and the promo's word rides back as the OAuth doors' ?promo_status= does (M3).
    try {
      const driver = db.rawDriver();
      promoStatus = (await onSignedUp(driver, {
        door: 'email',
        userId: consumed.userId,
        email: consumed.email,
        workspaceId: workspace.workspace_id,
        cookie: cookieHeader ?? '',
        pendingScanId: null,
        promo: consumed.promoCode,
        affiliateCode: consumed.affiliateCode,
      }, {
        redeemPromo: async (p) => {
          const done = await redeemPromo(driver, p);
          return done.ok ? 'applied' : done.reason;
        },
        tool: await affiliateToolFor(driver, process.env),
        defer: (task) => afterResponse(task),
        onError: async (error, step) => { await captureAndSend('web', error, { lane: `signup_${step}` }); },
      })).promoStatus;
    } catch (error) {
      console.error('sign-up module threw (verification stands):', error);
    }
  }

  return {
    status: 200,
    body: {
      status: 'verified',
      // The address this link was issued for, so the page can sign the person
      // in with the password they just set. Safe to say: the caller has just
      // proved they hold that inbox.
      email: consumed.email,
      workspace_id: workspace.workspace_id,
      funnel_id: workspace.funnel_id,
      // Non-zero means they took a seat rather than getting a workspace of
      // their own, which is a different landing: the workspace itself, not the
      // install wizard.
      joined_workspaces: joined.length,
      // Present only on the call that created it — the secret key's plaintext
      // exists once and `provisionWorkspace` cannot re-derive it.
      public_key: workspace.public_key,
      secret_key: workspace.secret_key,
      // CVL-587: the ?promo= code's outcome, a word ('applied' or the refusal's), only when the sign-up carried one.
      ...(promoStatus ? { promo_status: promoStatus } : {}),
    },
  };
}

/** CVL-612 P-01/P-02: the link's address and the invite it carries, read without spending it. */
async function peekLink(rawToken: unknown): Promise<VerifyOutcome> {
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (token.length === 0 || token.length > TOKEN_MAX) return refusal();
  const driver = (await getDb()).rawDriver();
  const link = await peekEmailVerification(driver, token);
  if (!link.ok) return refusal();
  return { status: 200, body: { email: link.email, joining: await pendingInviteOf(driver, link.inviteToken, link.email) } };
}

function refusal(): VerifyOutcome {
  return { status: 400, body: { error: 'this link is invalid or has expired' } };
}

/**
 * The JSON half — what the "Choose your password" screen calls on a press.
 * Body: { token, password, join? } (join: true takes the invite's seat, CVL-612). The password is checked here (H11: 10–72
 * characters, not a known-leaked one), and that refusal spends nothing: the token is consumed only by a request
 * that can finish.
 */
export async function POST(req: Request): Promise<Response> {
  // NO same-origin guard, unlike every other non-GET handler here, and the
  // reason is specific rather than an oversight: this route sets no cookie and
  // mutates nothing the CALLER owns. A forged cross-site POST could only spend
  // a token the attacker already holds, which provisions the ATTACKER's own
  // workspace. There is nothing to steal, and the guard would break the one
  // legitimate cross-site caller this route has — a person arriving from their
  // mail client.
  const limit = await sharedRateLimit(`verify:ip:${clientIp(req)}`, MAX_VERIFY_ATTEMPTS_PER_IP);
  if (!limit.ok) {
    return Response.json(
      { error: 'too many requests' },
      { status: 429, headers: { 'retry-after': String(limit.retryAfter) } },
    );
  }

  let body: { token?: unknown; password?: unknown; peek?: unknown; join?: unknown } | null;
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json(refusal().body, { status: 400 });
  }
  // CVL-612 P-01/P-02: a peek spends nothing and sets nothing. It answers the address the link confirms and where an
  // invite on it would seat its holder, for the page to say both before the press; a dead link gets the press's one
  // refusal. Whoever holds the link can already confirm it, so the peek tells them nothing the press would not.
  if (body?.peek === true) {
    const peeked = await peekLink(body.token);
    return Response.json(peeked.body, { status: peeked.status });
  }
  const password = typeof body?.password === 'string' ? body.password : '';
  // H11: 10-72 characters and not a known-leaked password, checked before anything is spent.
  const refusedPassword = await passwordRefusal(password);
  if (refusedPassword) return refusedPassword;
  const outcome = await verifyToken(body?.token, password, req.headers.get('cookie'), body?.join === true);
  return Response.json(outcome.body, { status: outcome.status });
}

/**
 * The link half — a person is standing on this URL, so it redirects. It
 * consumes nothing (see this file's header): the token rides the fragment to
 * the screen where the person chooses their password.
 */
export async function GET(req: Request): Promise<Response> {
  const limit = await sharedRateLimit(`verify:ip:${clientIp(req)}`, MAX_VERIFY_ATTEMPTS_PER_IP);
  if (!limit.ok) {
    // A plain 429 rather than the redirect below, deliberately. Redirecting to
    // `verified=0` would tell a person their link is dead when it is untouched
    // and still works — and nobody reaching this ceiling is a person: it takes
    // thirty presses in a minute. The bare answer is aimed at the machine that
    // will actually see it.
    return Response.json(
      { error: 'too many requests' },
      { status: 429, headers: { 'retry-after': String(limit.retryAfter) } },
    );
  }

  const token = (new URL(req.url).searchParams.get('token') ?? '').trim();
  // Only the shape is checked here; whether the token is live is the POST's
  // question. A link with no usable token has nothing to carry, so it lands on
  // the dead-link notice rather than a screen whose press could only fail.
  const target =
    token.length > 0 && token.length <= TOKEN_MAX
      ? `${appOrigin()}/app/#/auth?verify=${encodeURIComponent(token)}`
      : `${appOrigin()}/app/#/auth?verified=0`;
  return new Response(null, {
    status: 302,
    headers: {
      location: target,
      // This response carries a one-time credential in its location; an
      // intermediary caching it would hand the next person the last one's link.
      'cache-control': 'no-store',
    },
  });
}
