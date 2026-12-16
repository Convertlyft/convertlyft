import { TOTP_LIMIT_PER_MINUTE, adminRoute, clearSessionCookies, pathOf, readJsonBody } from '../../_lib/admin-guard.mjs';
import { enrollTotp, freshTokens, listFactors, sealTokens, unenrollFactor, verifyTotp } from '../../_lib/admin-gotrue.mjs';
import {
  audit,
  inTransaction,
  markTotpVerified,
  rateLimitHit,
  recordRefusal,
  revokeSession,
  updateSessionTokens,
} from '../../_lib/admin-store.mjs';
import { json } from '../../_lib/respond.mjs';

/**
 * /api/admin/auth/mfa — the TOTP second factor (decisions doc §2, R2 A).
 * Open to an aal1 session, because this is how a session becomes aal2.
 *
 *   GET                                  -> { aal, enrolled, stepUpAt }
 *   POST { step: 'enroll' }              -> { factorId, qrCode, secret }
 *        first sign-in only: refused once a verified TOTP factor exists
 *   POST { step: 'verify', code, factorId? }
 *        challenge + verify through GoTrue. At aal1 it is the sign-in's second
 *        factor; at aal2 it is the STEP-UP that money actions need (15 min).
 *        Either way the session becomes aal2 with step_up_at = now().
 */

/** GoTrue tokens good for a minute more, re-sealed on the row when refreshed. */
async function tokensFor(session, ip) {
  const fresh = await freshTokens(session.sealed, ip);
  if (!fresh) return null;
  if (fresh.changed) await updateSessionTokens(session.id, sealTokens(fresh.tokens));
  return fresh.tokens;
}

async function signedOut(res, session, reason) {
  await revokeSession(session.id, reason);
  return json(res, 401, { error: 'signed_out' }, { 'set-cookie': clearSessionCookies() });
}

export default adminRoute(async (req, res, { session, ip }) => {
  const tokens = await tokensFor(session, ip);
  if (!tokens) return signedOut(res, session, 'gotrue_refresh_failed');
  const factors = await listFactors(tokens.accessToken);
  if (!factors) return json(res, 502, { error: 'auth_unreachable' });
  const verified = factors.filter((f) => f.type === 'totp' && f.status === 'verified');

  if (req.method === 'GET') {
    return json(res, 200, { aal: session.aal, enrolled: verified.length > 0, stepUpAt: session.stepUpAt });
  }

  const body = await readJsonBody(req);
  const userAgent = req.headers?.['user-agent'] ?? null;
  const who = { actorId: session.actorId, actorEmail: session.email, ip, userAgent };

  if (body?.step === 'enroll') {
    if (verified.length > 0) return json(res, 409, { error: 'already_enrolled' });
    // An abandoned enrolment leaves an unverified factor behind; clear it first.
    for (const f of factors.filter((x) => x.type === 'totp' && x.status !== 'verified')) {
      await unenrollFactor(tokens.accessToken, f.id);
    }
    const enrolled = await enrollTotp(tokens.accessToken);
    if (!enrolled) return json(res, 502, { error: 'enroll_failed' });
    await audit({ ...who, action: 'admin.mfa.enroll_started', targetType: 'mfa_factor', targetId: enrolled.factorId });
    return json(res, 200, enrolled);
  }

  if (body?.step === 'verify') {
    const code = String(body.code ?? '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(code)) return json(res, 400, { error: 'bad_code' });
    const limited = await rateLimitHit(`totp:${session.id}`, TOTP_LIMIT_PER_MINUTE);
    if (limited.over) {
      if (limited.first) await recordRefusal({ reason: 'rate_limited:totp', path: pathOf(req), ip, actorId: session.actorId });
      return json(res, 429, { error: 'rate_limited' });
    }
    // An enrolment in progress names its factor; otherwise the verified one.
    const factorId = typeof body.factorId === 'string' && factors.some((f) => f.id === body.factorId && f.type === 'totp')
      ? body.factorId
      : verified[0]?.id;
    if (!factorId) return json(res, 409, { error: 'not_enrolled' });
    const action = session.aal === 'aal2' ? 'admin.step_up' : 'admin.mfa.verified';
    const result = await verifyTotp(tokens.accessToken, factorId, code);
    if (!result.ok || result.aal !== 'aal2') {
      await recordRefusal({ reason: 'totp_failed', path: pathOf(req), ip, actorId: session.actorId });
      await audit({ ...who, action, outcome: 'refused', reason: 'wrong or expired code' });
      return json(res, 400, { error: 'wrong_code' });
    }
    await inTransaction(async (c) => {
      await markTotpVerified(session.id, sealTokens(result.tokens), c);
      await audit({ ...who, action, targetType: 'admin_session', targetId: session.id, after: { aal: 'aal2' } }, c);
    });
    return json(res, 200, { aal: 'aal2', stepUpAt: new Date().toISOString() });
  }

  return json(res, 400, { error: 'bad_step' });
}, { methods: ['GET', 'POST'], aal: 'aal1' });
