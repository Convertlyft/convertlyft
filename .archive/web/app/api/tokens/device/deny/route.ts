import { getDb, denyDeviceCode } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../../lib/auth';
import { assertSameOrigin } from '../../../../../lib/same-origin';

/**
 * POST /api/tokens/device/deny — the reject half of the approval screen.
 * Cookie-authenticated state change — same CSRF guard as approve, and for
 * the same reason (68-csrf-coverage.test.ts).
 *
 * `member`, not `owner`, and that survives the rule that made minting an
 * owner-only act: denying destroys a REQUEST for a credential, before any
 * credential exists. It is the safe direction, and it is the one the 2am case
 * needs. What it is NOT is unbounded — `authorizeSessionWorkspace` proves the
 * caller's role in their own workspace and nothing about the row, so the
 * workspace it resolved is passed on to `denyDeviceCode` and the row is
 * matched against it there. Before that argument existed this check was
 * decorative: it passed, and the write it guarded named no workspace at all
 * (`packages/db/tests/device-code-tenancy.test.ts`).
 */
export async function POST(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const authz = await authorizeSessionWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse({ status: authz.status, error: authz.error });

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
  const result = await denyDeviceCode(db.rawDriver(), {
    userCode: user_code,
    workspaceId: authz.workspaceId,
  });
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: result.reason === 'not_found' ? 404 : 409 });
  }
  return Response.json({ ok: true }, { status: 200 });
}
