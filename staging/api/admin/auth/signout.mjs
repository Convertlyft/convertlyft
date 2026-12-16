import { adminRoute, clearSessionCookies, readJsonBody } from '../../_lib/admin-guard.mjs';
import { gotrueLogout, unsealTokens } from '../../_lib/admin-gotrue.mjs';
import { audit, revokeAllSessions, signOutSession } from '../../_lib/admin-store.mjs';
import { json } from '../../_lib/respond.mjs';

/**
 * POST /api/admin/auth/signout                 — end this session, and this admin's open view-as/amend grants
 * POST /api/admin/auth/signout { everywhere }  — "sign out everywhere": every
 *   open admin session of this admin, and GoTrue's sessions with them (§3).
 * Open at aal1 so a half-finished sign-in can be abandoned. Writes rule: Origin,
 * Sec-Fetch-Site and CSRF, like every other admin write.
 */
export default adminRoute(async (req, res, { session, ip }) => {
  const body = (await readJsonBody(req)) ?? {};
  const everywhere = body.everywhere === true;
  const ended = everywhere
    ? await revokeAllSessions(session.actorId, 'signed_out_everywhere')
    : (await signOutSession(session.id, session.actorId, 'signed_out'), 1);
  await audit({
    actorId: session.actorId, actorEmail: session.email, action: everywhere ? 'admin.sign_out_everywhere' : 'admin.sign_out',
    targetType: 'admin_session', targetId: session.id, after: { sessions_ended: ended }, ip,
    userAgent: req.headers?.['user-agent'] ?? null,
  });
  const tokens = unsealTokens(session.sealed);
  if (tokens?.accessToken) await gotrueLogout(tokens.accessToken, everywhere ? 'global' : 'local');
  return json(res, 200, { ok: true, sessionsEnded: ended }, { 'set-cookie': clearSessionCookies() });
}, { methods: ['POST'], aal: 'aal1' });
