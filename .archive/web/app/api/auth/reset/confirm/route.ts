import { captureSignalThrottled } from '@convertlyft/db/server-errors';
import { getDb, sessionIdOfToken } from '@convertlyft/db';
import { otpSessionFromResetLink, resetLinkLifeSeconds, verifyAccountToken } from '../../../../../lib/account';
import { getAuthProvider, passwordRefusal } from '../../../../../lib/auth-provider';
import { revokeAllAccessOf } from '../../../../../lib/end-access';
import { clientIp, limitResponse, sharedRateLimit } from '../../../../../lib/rate-limit';
import { assertSameOrigin } from '../../../../../lib/same-origin';

/** H3: per-IP ceiling. A person resets once; anything near this is a machine. */
const MAX_RESET_CONFIRMS_PER_IP = 10;

/**
 * POST /api/auth/reset/confirm — finish a password reset (CVL-66 / S2, PRD
 * story 23). Body: { access_token, password }. The token is the one the
 * Supabase Auth recovery link puts in the URL fragment; the reset page reads
 * it there and posts it here, so it never lands in a server log or a
 * Referer header.
 *
 * No session is minted on success: the user signs in with the new password,
 * which is also the proof to them that it took.
 */
export async function POST(req: Request): Promise<Response> {
  // Posted by our own /reset page, which read the token out of the URL
  // fragment — so same-origin is the only shape this request legitimately has
  // (CVL-25 / M5's rule).
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const limit = await sharedRateLimit(`reset-confirm:ip:${clientIp(req)}`, MAX_RESET_CONFIRMS_PER_IP);
  if (!limit.ok) return limitResponse(limit);

  let body: { access_token?: unknown; password?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  const accessToken = typeof body.access_token === 'string' ? body.access_token.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (accessToken.length === 0) {
    return Response.json({ error: 'this reset link is invalid or has expired' }, { status: 401 });
  }
  // H3 (SPEED-SCALE-BUILD): only a token minted by a reset link may set a
  // password here. An ordinary session token — say one lifted from a signed-in
  // browser — would otherwise turn its hour of life into a permanent takeover.
  const holder = await verifyAccountToken(accessToken);
  if (holder === null) {
    return Response.json({ error: 'this reset link is invalid or has expired' }, { status: 401 });
  }
  if (!holder.recovery && !holder.otp) {
    return Response.json({ error: 'only a password reset link can set a new password' }, { status: 403 });
  }
  if (!holder.recovery) {
    // CVL-704: GoTrue's implicit flow signs a reset link in as `otp`. Such a session is taken only inside the user's
    // latest link's life, read from the server's rows (account.ts, otpSessionFromResetLink).
    const life = resetLinkLifeSeconds();
    if (life === null) {
      captureSignalThrottled('web', 'auth.reset.otp_exp_unset');
      return Response.json({ error: 'password reset is unavailable right now; try again later' }, { status: 503 });
    }
    if (!(await otpSessionFromResetLink(holder.userId, sessionIdOfToken(accessToken), life))) {
      return Response.json({ error: 'only a password reset link can set a new password' }, { status: 403 });
    }
  }
  // H11: 10-72 characters and not a known-leaked password, checked before anything is spent.
  const refusedPassword = await passwordRefusal(password);
  if (refusedPassword) return refusedPassword;

  const result = await getAuthProvider().updatePassword(accessToken, password);
  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.status });
  }
  // CVL-1074 (owner, 4 Dec): a new password ends everything the account holds. Every token the person made, in every
  // workspace (MCP OAuth rows included), is revoked, with any OAuth code or approved device code not yet redeemed, and every session is signed out (scope=global), so a browser
  // or tool someone else holds goes with the old password. readAccount checks auth.sessions, so it takes effect at once.
  // The password is already set, so a step that fails still answers 200 (an error here would tell the person the
  // reset failed while the new password works, and their link is spent), but never silently: ended_everywhere says
  // so to the page, and a signal says so to us.
  // Sign-out first (BL on #2770): while any session lives it can approve a device, consent to OAuth or mint a token,
  // and a grant made after the spend below would outlive the reset. Both steps run whatever the sign-out answers.
  const signedOut = await getAuthProvider().signOut(accessToken).catch(() => false);
  const revoked = await getDb().then((db) => revokeAllAccessOf(db.rawDriver(), holder.userId)).then(() => true, () => false);
  if (!revoked) captureSignalThrottled('web', 'auth.reset.token_revoke_failed');
  if (!signedOut) captureSignalThrottled('web', 'auth.reset.signout_failed');
  return Response.json({ ok: true, ended_everywhere: revoked && signedOut }, { status: 200 });
}
