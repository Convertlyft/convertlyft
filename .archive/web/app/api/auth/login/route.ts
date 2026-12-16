import {
  claimPendingInvites,
  getDb,
  listWorkspacesForUser,
  tagInternalVisitor,
  anonymousIdFrom,
} from '@convertlyft/db';
import { clearLegacyAccountCookieHeader, sessionCookieHeaders } from '../../../../lib/account';
import { NO_WORKSPACE_REFUSAL } from '../../../../lib/auth-flow';
import { getAuthProvider } from '../../../../lib/auth-provider';
import { clientIp, limitResponse, recentSignInFailures, recordSignInFailure, sharedRateLimit, signInLock } from '../../../../lib/rate-limit';
import { captchaRefusal, turnstileConfig, verifyTurnstile } from '../../../../lib/turnstile';
import { assertSameOrigin } from '../../../../lib/same-origin';

/** Per-minute ceilings on sign-in attempts, by IP and by the address being
 *  tried (CVL-25 / M3). This endpoint had no limit at all, and because
 *  credentials are proxied server-side the upstream sees our egress IP — so
 *  Supabase's own throttling was protecting nobody. */
const MAX_LOGINS_PER_IP = 30;
const MAX_LOGINS_PER_EMAIL = 10;

/**
 * POST /api/auth/login — email+password sign-in (CVL-64 / S1). Body:
 * { email, password, invite_token }. Verified by the auth provider (Supabase
 * Auth in prod); on success the access token becomes the HttpOnly account
 * cookie. Invalid credentials are a uniform 401 — no user enumeration.
 *
 * CVL-80 / T5: signing in is also how a workspace invite is claimed, because
 * an invited teammate may already have an account from somewhere else — they
 * follow the same invite link and land here instead of on signup. The CVL-25
 * security batch (H2) re-keyed that claim onto the link's TOKEN: a sign-in
 * carrying no token joins nothing, so merely holding an address an owner
 * happens to have typed is no longer a seat. Claims run only after the
 * password check — a failed sign-in joins nothing either way.
 */
export async function POST(req: Request): Promise<Response> {
  // Login CSRF is a real shape: a cross-site POST here would swap a victim's
  // account cookie for the attacker's, and everything they then did would be
  // recorded against the attacker's workspace (CVL-25 / M5's rule).
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  let body: { email?: unknown; password?: unknown; invite_token?: unknown };
  try {
    body = (await req.json()) as typeof body;
    // CVL-612 P-05: JSON that is not an object (`null`, a number) is no body either: a 400, never a 500.
    if (!body || typeof body !== 'object') throw new TypeError('not an object');
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const inviteToken = typeof body.invite_token === 'string' ? body.invite_token.trim() : '';
  if (email.length === 0 || password.length === 0) {
    return Response.json({ error: 'email and password are required' }, { status: 400 });
  }

  const ip = clientIp(req);
  for (const [key, ceiling] of [
    [`login:ip:${ip}`, MAX_LOGINS_PER_IP],
    [`login:email:${email}`, MAX_LOGINS_PER_EMAIL],
  ] as const) {
    const limit = await sharedRateLimit(key, ceiling);
    if (!limit.ok) return limitResponse(limit);
  }
  // H8 (SPEED-SCALE-BUILD): an address locks after 5 wrong passwords in 15
  // minutes (longer at 10 an hour, 20 a day). Counted for every address, real
  // or not, so a lock says nothing about whether an account exists.
  const lock = await signInLock(`login:fail:${email}`);
  if (!lock.ok) return limitResponse(lock);
  // H10: after 3 wrong passwords for this address in 15 minutes, the next try needs a Turnstile token.
  const turnstile = turnstileConfig();
  if (turnstile && (await recentSignInFailures(`login:fail:${email}`)) >= 3) {
    const captchaToken = typeof (body as { captcha_token?: unknown }).captcha_token === 'string' ? String((body as { captcha_token?: unknown }).captcha_token) : '';
    if (!(await verifyTurnstile(turnstile, captchaToken, ip))) return captchaRefusal(turnstile);
  }

  const result = await getAuthProvider().signIn(email, password, ip);
  if (!result.ok) {
    if (result.status === 401) await recordSignInFailure(`login:fail:${email}`);
    return Response.json({ error: result.error }, { status: result.status, headers: result.status === 429 ? { 'retry-after': '60' } : {} });
  }

  let joined: string[] = [];
  try {
    joined = await claimPendingInvites(
      (await getDb()).rawDriver(),
      result.userId,
      result.email,
      inviteToken || null,
    );
  } catch (error) {
    // A claim failure must not cost a valid sign-in; the invite stays
    // pending and the next sign-in claims it.
    console.error('invite claim failed (retried on next sign-in):', error);
  }

  // CVL-133 — the cookie is gated, mirroring the OAuth callback. A valid
  // password does not prove an invite, so the account must show a door.
  //
  // CVL-229, applied to production 2026-08-18: GoTrue's public /signup is no
  // longer a way to mint one. The before-user-created hook refuses the email
  // provider (403, no row written); `disable_signup` stays FALSE because the
  // flag would also break new-user OAuth signups.
  //
  // That closed the door upstream; it did not make this gate redundant, and
  // this gate is not to be removed on the strength of it. The hook is prod
  // auth CONFIG rather than code — an environment built from this repository
  // without it has the old hole — accounts minted before 2026-08-18 still
  // [removed when published: a note that named a real site or a private business detail]
  // in order of what they prove:
  // a claimed invite (this sign-in's join), the signup receipt in
  // app_metadata (cvl_invited — admin-written, unforgeable by the anon key),
  // OWNER_EMAIL (no longer seeds memberships — H4, SPEED-SCALE-BUILD), or an
  // existing workspace membership. An out-of-band account has none: the
  // GoTrue row stays inert, exactly like a denied OAuth landing. Since
  // CVL-229 no NEW such row can be written in production, but the rows
  // already there are still refused here, which is what "inert" has always
  // meant on this path.
  const ownerEmail = process.env.OWNER_EMAIL;
  const isOwner = !!ownerEmail && ownerEmail.trim().toLowerCase() === result.email.toLowerCase();
  // OPEN SIGNUP REMOVED `result.invited` FROM THIS LIST, and that removal is
  // load-bearing rather than tidying.
  //
  // `cvl_invited` is written into app_metadata by our own account-creating call
  // and by nothing else, so while signup was invite-gated it genuinely proved a
  // door had been passed. The moment signup is open, EVERY account we create
  // carries it — including one created ten seconds ago whose address has not
  // been confirmed and which owns nothing. Leaving it here would have handed a
  // cookie to exactly the population §7.3 exists to hold back, and it would
  // have done it silently, because the flag's meaning changed while its name
  // did not. It stays as a RECEIPT (this row came through our route, not the
  // anon key) and is no longer a DOOR.
  //
  // What is left is `gateSignIn`'s predicate, unweakened: OWNER_EMAIL, or a
  // membership row. `joined` is the third form of the same thing — an invite
  // claimed on this very sign-in IS a membership row, written moments ago.
  let allowed = joined.length > 0 || isOwner;
  if (!allowed) {
    const memberships = await listWorkspacesForUser((await getDb()).rawDriver(), result.userId);
    allowed = memberships.length > 0;
  }
  if (!allowed) {
    // Only reachable with the correct password, so this is not an oracle a
    // stranger can read; the sentence sends a real person to the right door.
    // CVL-870: only a CONFIRMED account gets here. GoTrue refuses an
    // unconfirmed address at /token, which this route answers as a 401
    // above, and since CVL-570 such a row's password is one nobody knows.
    // So the sentence is the true one, an account in no workspace, and
    // the code tells the gate not to offer a confirmation link.
    return Response.json({ error: NO_WORKSPACE_REFUSAL, code: 'no_workspace' }, { status: 403 });
  }

  // S34 (Q20) — "any browser that ever logs in as one [of the six production
  // users] is internal from then on". Four of the six sign in here with a
  // password, so the OAuth callback alone would never see them. Same store as
  // the callback (@convertlyft/db signup-stitch), only after the gate admitted
  // this sign-in, and it never costs the sign-in.
  try {
    await tagInternalVisitor((await getDb()).rawDriver(), {
      userId: result.userId,
      anonymousId: anonymousIdFrom(req.headers.get('cookie')),
    });
  } catch (error) {
    console.error('internal browser tag failed (sign-in stands):', error);
  }

  return Response.json(
    {
      user_id: result.userId,
      email: result.email,
      joined_workspaces: joined.length,
      // The workspace this sign-in's invite just joined, so the invite page can
      // land there rather than reload onto a link that is now used up.
      ...(joined[0] ? { workspace_id: joined[0] } : {}),
    },
    // CVL-618: both cookies, 30 days each (account.ts sessionCookieHeaders): never a browser-session cookie.
    { status: 200, headers: [...sessionCookieHeaders(result.accessToken, result.refreshToken).map((c): [string, string] => ['set-cookie', c]), ['set-cookie', clearLegacyAccountCookieHeader()]] },
  );
}
