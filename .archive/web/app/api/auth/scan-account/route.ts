import { randomBytes } from 'node:crypto';
import {
  DEFAULT_WORKSPACE_NAME,
  SCAN_EMAIL_ACCOUNT_FLAG,
  affiliateToolFor,
  anonymousIdFrom,
  findAuthAccountByEmail,
  getDb,
  normalizeTimezone,
  onSignedUp,
  peekScanAccountLink,
  provisionWorkspace,
  restoreScanAccountLink,
  sendSignupConversion,
  sessionIdFrom,
  spendScanAccountLink,
  type PgDriver,
  type SpentScanAccountLink,
} from '@convertlyft/db';
import { sendWelcomeEmail } from '@convertlyft/db/lifecycle-email-send';
import { isFlagOn } from '@convertlyft/db/runtime-flags';
import { captureAndSend } from '@convertlyft/db/server-errors';
import { clearLegacyAccountCookieHeader, sessionCookieHeaders } from '../../../../lib/account';
import { afterResponse } from '../../../../lib/after-response';
import { appOrigin, getAuthProvider } from '../../../../lib/auth-provider';
import { clientIp, sharedRateLimit } from '../../../../lib/rate-limit';
import { assertSameOrigin } from '../../../../lib/same-origin';

/**
 * POST /api/auth/scan-account — CVL-567 (owner, 2026-10-29; Orch plan approval 2026-11-01): the free scan email's link
 * opens a free account for the address it went to. Behind the runtime flag scan_email_account (default OFF; off, every
 * call is the dead-link answer).
 *
 * THERE IS NO GET. The email's link is /app/#/auth?scan_account=<token>: the token rides the FRAGMENT, which no browser
 * sends to a server, so a link scanner following it fetches the static app and spends nothing. The app's screen asks
 * this door with a POST: { token, peek: true } is a READ (the address, masked, so the screen can say whose account it
 * opens before the press); { token } is the press.
 *
 * THE PRESS spends the link in one statement (scan-account-link.ts), and from then on uses only what the link stored at
 * mint: its address and its scan, never an address or scan from the request.
 *   - The address has an account already, confirmed OR NOT: nothing is written to it and no cookie is minted. A link is
 *     never a way into an account that exists, and an unconfirmed one may have been started by a stranger who typed
 *     this address (pre-account takeover): the answer sends the person to sign in, with the scan to claim.
 *   - Otherwise the account is made: unconfirmed with a random password, its workspace provisioned, then confirmed with
 *     a second random password nobody knows (the press proves the inbox, as verify's does), and the person is signed
 *     in. They can choose a password later ("Forgot password"). The app then opens the crawl findings, whose claim takes
 *     the scan (pending-scan.js; claim-scan refuses a scan another account holds).
 *   - A press that fails part-way puts the link back with the account it made, so the retry finishes that account and
 *     no other, at most MAX_FAILED_PRESSES - 1 times.
 * One 400 for an unknown, used, expired or malformed link, and for every call while the flag is off.
 * Rate-limited per IP; same-origin, since it sets a cookie.
 */

const MAX_PER_IP = 30;
const DEAD = { error: 'this link is invalid or has expired' };
const dead = () => Response.json(DEAD, { status: 400 });
// Verify's own words for the same moment (verify/route.ts).
const TRY_AGAIN = { error: 'We could not finish setting up your account. Press the same link again in a minute.' };

export async function POST(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const limit = await sharedRateLimit(`scan-account:ip:${clientIp(req)}`, MAX_PER_IP);
  if (!limit.ok) {
    return Response.json({ error: 'too many requests' }, { status: 429, headers: { 'retry-after': String(limit.retryAfter) } });
  }
  let body: { token?: unknown; peek?: unknown; timezone?: unknown } | null;
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return dead();
  }
  const driver = (await getDb()).rawDriver();
  if (!(await isFlagOn(driver, SCAN_EMAIL_ACCOUNT_FLAG))) return dead();

  if (body?.peek === true) {
    const masked = await peekScanAccountLink(driver, body.token);
    return masked ? Response.json({ email: masked }, { status: 200 }) : dead();
  }

  const link = await spendScanAccountLink(driver, body?.token);
  if (!link) return dead();
  const token = String(body?.token);
  try {
    return await press(req, driver, link, token, normalizeTimezone(body?.timezone));
  } catch (error) {
    await restoreScanAccountLink(driver, token, link.email, null).catch(() => false);
    await captureAndSend('web', error, { lane: 'scan_account' });
    return Response.json(TRY_AGAIN, { status: 503 });
  }
}

async function press(req: Request, driver: PgDriver, link: SpentScanAccountLink, token: string, timezone: string | null): Promise<Response> {
  const signIn = () => Response.json({ status: 'sign_in', scan_id: link.scanId }, { status: 200 });
  const provider = getAuthProvider();

  // Whose account: one this link made on an earlier, failed press (finished below), or a new one. Any other account
  // for the address, confirmed or not, is never touched.
  const existing = await findAuthAccountByEmail(driver, link.email);
  let userId: string;
  if (existing) {
    if (existing.id !== link.userId || existing.emailConfirmedAt) return signIn();
    userId = existing.id;
  } else {
    const created = await provider.createUnverifiedUser(link.email, randomBytes(32).toString('base64url'));
    if (!created.ok) {
      // 409: someone made an account for the address since the link was minted; the same rule as above.
      if (created.status === 409) return signIn();
      throw new Error(`scan-account: could not create the account (${created.status})`);
    }
    userId = created.userId;
  }

  // From here a failure puts the link back with this account, so the retry finishes it.
  let workspace: Awaited<ReturnType<typeof provisionWorkspace>>;
  const password = randomBytes(32).toString('base64url');
  try {
    workspace = await provisionWorkspace(driver, { userId, timezone });
    if (!(await provider.adoptUnverifiedUser(userId, password))) throw new Error('scan-account: could not confirm the account');
  } catch (error) {
    await restoreScanAccountLink(driver, token, link.email, userId).catch(() => false);
    await captureAndSend('web', error, { lane: 'scan_account' });
    return Response.json(TRY_AGAIN, { status: 503 });
  }

  const cookieHeader = req.headers.get('cookie');
  // The welcome mail carries the one-time key, so only the press that made the workspace sends it. The sign-up's
  // counts run once per account: on this press, or on the retry of the press that made it and then failed (which
  // returned before reaching them).
  if (workspace.created) {
    // As verify's: each best-effort, never costing the account.
    try {
      const sent = await sendWelcomeEmail({
        to: link.email, origin: appOrigin(), workspaceId: workspace.workspace_id, userId,
        workspaceName: DEFAULT_WORKSPACE_NAME, publicKey: workspace.public_key,
      });
      if (!sent.ok) await captureAndSend('web', new Error(`welcome email not sent: ${sent.error}`), { lane: 'welcome_email' });
    } catch (error) {
      await captureAndSend('web', error, { lane: 'welcome_email' });
    }
  }
  if (workspace.created || link.userId === userId) {
    try {
      await sendSignupConversion({
        env: process.env, origin: appOrigin(), userId, anonymousId: anonymousIdFrom(cookieHeader),
        sessionId: sessionIdFrom(cookieHeader), provider: 'email', db: driver,
      });
    } catch (error) {
      console.error('scan-account: signup conversion threw (the account stands):', error);
    }
    try {
      await onSignedUp(driver, {
        door: 'email', userId, email: link.email, workspaceId: workspace.workspace_id,
        cookie: cookieHeader ?? '', pendingScanId: link.scanId, promo: null,
      }, {
        tool: await affiliateToolFor(driver, process.env),
        defer: (task) => afterResponse(task),
        onError: async (error, step) => { await captureAndSend('web', error, { lane: `signup_${step}` }); },
      });
    } catch (error) {
      console.error('scan-account: sign-up module threw (the account stands):', error);
    }
  }

  // The account is whole; a sign-in that fails now is the usual sign-in screen ("Forgot password" sets one).
  const signed = await provider.signIn(link.email, password, clientIp(req));
  if (!signed.ok) {
    await captureAndSend('web', new Error(`scan-account: sign-in after create failed: ${signed.status}`), { lane: 'scan_account' });
    return signIn();
  }
  return Response.json(
    { status: 'signed_in', scan_id: link.scanId, created: workspace.created },
    { status: 200, headers: [...sessionCookieHeaders(signed.accessToken, signed.refreshToken).map((c): [string, string] => ['set-cookie', c]), ['set-cookie', clearLegacyAccountCookieHeader()]] },
  );
}
