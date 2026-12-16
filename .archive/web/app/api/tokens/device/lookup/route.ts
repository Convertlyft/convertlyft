import { getDb, findPendingDeviceCode } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../../lib/auth';

/**
 * GET /api/tokens/device/lookup?user_code=XXXX-XXXX — what the approval
 * screen shows BEFORE the tap (CVL-175). Session-authenticated (any member),
 * read-only: a page reload must not advance the poll state machine.
 */
export async function GET(req: Request): Promise<Response> {
  const authz = await authorizeSessionWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse({ status: authz.status, error: authz.error });

  const url = new URL(req.url);
  const userCode = url.searchParams.get('user_code');
  if (!userCode) {
    return Response.json({ error: 'user_code is required' }, { status: 400 });
  }

  const db = await getDb();
  const pending = await findPendingDeviceCode(db.rawDriver(), userCode);
  if (!pending) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  return Response.json(
    { client_id: pending.clientId, scopes: pending.requestedScopes, expired: pending.expired },
    { status: 200 },
  );
}
