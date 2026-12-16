import { readCookie } from '../../_lib/account.mjs';
import { isOwnerEmail } from '../../_lib/gate.mjs';
import { exchangePkceCode, oauthEnv, queryParam } from '../../_lib/oauth.mjs';
import {
  OAUTH_COOKIE,
  SIGN_IN_LIMIT_PER_MINUTE,
  admitRequest,
  clientIp,
  csrfCookie,
  pathOf,
  sessionCookie,
} from '../../_lib/admin-guard.mjs';
import { sealTokens, sealingConfigured, tokenClaims } from '../../_lib/admin-gotrue.mjs';
import {
  SESSION_ABSOLUTE_HOURS,
  audit,
  bootstrapAdmin,
  createSession,
  findAdmin,
  inTransaction,
  recordRefusal,
} from '../../_lib/admin-store.mjs';
import { json, redirect } from '../../_lib/respond.mjs';

/**
 * GET /api/admin/auth/callback — where GoTrue returns the admin sign-in.
 *
 * Exchange the code against the `google.`-tagged verifier cookie, then:
 *   - the address must be confirmed (the customer callback admits the owner
 *     without that check; this one never does);
 *   - the GoTrue user id must hold a live admin_users row, OR admin_users is
 *     empty and the address is exactly OWNER_EMAIL (the one-shot bootstrap, R1);
 *   - a session row is written at aal1 with GoTrue's tokens sealed on it, and
 *     the browser gets only the opaque `__Host-cvl_admin` token and the CSRF
 *     cookie. Nothing else opens until TOTP lifts the session to aal2.
 * No invite claim, no workspace provisioning, no signup stitch, no __Host-cvl_account.
 * Every outcome, refused ones included, writes admin_audit.
 */
const PAGE = '/app/admin';

export default async function handler(req, res) {
  if (!(await admitRequest(req, res, { bucket: 'signin', limit: SIGN_IN_LIMIT_PER_MINUTE }))) return undefined;
  if (req.method !== 'GET') {
    res.setHeader('allow', 'GET');
    return json(res, 405, { error: 'method_not_allowed' });
  }
  const ip = clientIp(req);
  const userAgent = req.headers?.['user-agent'] ?? null;
  const clearOauth = `${OAUTH_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
  const bounce = (reason) =>
    redirect(res, `${PAGE}#/login?error=${reason}`, { 'set-cookie': clearOauth, 'cache-control': 'no-store' });

  const refuse = async (reason, who = {}) => {
    await recordRefusal({ reason: `sign_in:${reason}`, path: pathOf(req), ip, actorId: who.userId ?? null });
    await audit({
      actorId: who.userId ?? null, actorEmail: who.email ?? null, action: 'admin.sign_in', outcome: 'refused',
      reason, ip, userAgent,
    }).catch((error) => console.error('[cvl-admin] refused sign-in not audited:', error?.message ?? error));
    return bounce(reason);
  };

  const env = oauthEnv();
  if (!env || !sealingConfigured()) return bounce('not_configured');
  const parked = readCookie(req, OAUTH_COOKIE) ?? '';
  const code = queryParam(req, 'code');
  if (!parked.startsWith('google.') || !code || queryParam(req, 'error') !== null) return refuse('bad_state');

  const exchange = await exchangePkceCode(env, code, parked.slice('google.'.length), ip);
  if (!exchange.ok) {
    console.error('[cvl-admin] sign-in exchange failed:', exchange.error);
    return bounce('exchange_failed');
  }
  const who = { userId: exchange.userId, email: exchange.email };
  if (!exchange.emailConfirmed) return refuse('email_unconfirmed', who);
  if (!exchange.refreshToken) return bounce('exchange_failed');

  try {
    let admin = await findAdmin(exchange.userId);
    if (!admin && isOwnerEmail(exchange.email)) {
      admin = await bootstrapAdmin({ userId: exchange.userId, email: exchange.email, ip, userAgent });
    }
    if (!admin) return refuse('not_admin', who);

    const aal = tokenClaims(exchange.accessToken).aal === 'aal2' ? 'aal2' : 'aal1';
    const sealed = sealTokens({
      accessToken: exchange.accessToken,
      refreshToken: exchange.refreshToken,
      expiresAt: exchange.expiresAt ?? Math.floor(Date.now() / 1000) + 3600,
    });
    const session = await inTransaction(async (c) => {
      const created = await createSession({ actorId: admin.user_id, aal, sealed, ip, userAgent }, c);
      await audit({
        actorId: admin.user_id, actorEmail: admin.email, action: 'admin.sign_in', targetType: 'admin_session',
        targetId: created.id, after: { aal, provider: 'google' }, ip, userAgent,
      }, c);
      return created;
    });
    const maxAge = SESSION_ABSOLUTE_HOURS * 3600;
    return redirect(res, `${PAGE}#/mfa`, {
      'set-cookie': [clearOauth, sessionCookie(session.token, maxAge), csrfCookie(session.csrf, maxAge)],
      'cache-control': 'no-store',
    });
  } catch (error) {
    console.error('[cvl-admin] sign-in failed closed:', error?.message ?? error);
    return bounce('unavailable');
  }
}
