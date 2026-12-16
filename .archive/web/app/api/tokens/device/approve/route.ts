import { getDb, approveDeviceCode } from '@convertlyft/db';
import { signedInRecently } from '../../../../../lib/account';
import { authErrorResponse, authorizationPresented, authorizeSessionWorkspace } from '../../../../../lib/auth';
import { assertSameOrigin } from '../../../../../lib/same-origin';

/**
 * POST /api/tokens/device/approve — the tap (CVL-175).
 *
 * OWNER ONLY, changed from `member` by owner decision 2026-08-27, for the same
 * reason `POST /api/tokens` moved: approving a device code MINTS a PAT, and
 * minting a credential is a write. The role read HERE, at the moment of the
 * tap, is still what clamps the granted scopes — never re-derived later, so a
 * role change afterwards cannot widen or narrow a decision that was already
 * made. That clamp now always reads `owner` from this caller and is kept
 * anyway: `approveDeviceCode` takes the role as DATA, and a function that
 * trusts its caller to have gated it is a function with no rule of its own.
 *
 * The reject half stays `member` (`../deny/route.ts`) — denying destroys a
 * request for a credential before any credential exists, which is the safe
 * direction and the one a teammate needs at 2am.
 *
 * Cookie-authenticated state change, so it needs the same CSRF guard every
 * other one carries (68-csrf-coverage.test.ts) — without it, a cross-site
 * page could drive a signed-in member's browser into approving a device
 * code the ATTACKER requested, minting the attacker a PAT for the victim's
 * workspace.
 */
export async function POST(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  // CVL-990 F1, as `POST /api/tokens`: the tap mints a credential, and a credential never mints one. A request that
  // presents an Authorization header (any scheme) is refused before the cookie is read.
  if (authorizationPresented(req)) {
    return Response.json(
      { error: 'a token cannot approve a device: sign in and send this without an Authorization header', code: 'token_cannot_mint' },
      { status: 403 },
    );
  }

  // TEAM-INVITES §3.2: minting a credential is the API access right. The
  // Owner holds it; a seat holds it when the Owner ticked it.
  const authz = await authorizeSessionWorkspace(req, 'api_access');
  if (!authz.ok) return authErrorResponse({ status: authz.status, error: authz.error });
  // H3, as `POST /api/tokens`: the tap mints a long-lived credential, so it
  // needs a sign-in from the last 15 minutes.
  if (!signedInRecently(authz.account)) {
    return Response.json(
      { error: 'sign in again to approve a device', code: 'reauth_required' },
      { status: 401 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }
  const { user_code } = (body ?? {}) as { user_code?: unknown };
  if (typeof user_code !== 'string' || user_code === '') {
    return Response.json({ error: 'user_code is required' }, { status: 400 });
  }

  const db = await getDb();
  const result = await approveDeviceCode(db.rawDriver(), {
    userCode: user_code,
    workspaceId: authz.workspaceId,
    approvedBy: authz.account.userId,
    seat: authz.membership,
  });
  if (!result.ok) {
    const status =
      result.reason === 'not_found'
        ? 404
        : result.reason === 'no_grantable_scope'
          ? 403
          : 409;
    return Response.json({ error: result.reason }, { status });
  }
  return Response.json({ granted_scopes: result.grantedScopes }, { status: 200 });
}
