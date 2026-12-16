import { getDb, isUuid } from '@convertlyft/db';
import { authErrorResponse, authorizeWorkspace } from '../../../../../lib/auth';
import { assertSameOrigin } from '../../../../../lib/same-origin';

/**
 * POST /api/workspaces/[id]/secret-key — issue a new secret key for this
 * workspace and retire the old one (CVL-25 / H3 c+d). Owner only, same-origin.
 *
 * WHY THIS EXISTS. The secret key is a full-tenant credential and was emitted
 * exactly once, in the 201 body of POST /api/workspaces, with no way to read
 * it again — while the onboarding copy told people it "lives in Settings",
 * where Settings deliberately does not show it. An owner who lost theirs, or
 * who had reason to believe it had leaked, had no route at all: `revokeKey`
 * existed in the data layer with no caller anywhere.
 *
 * THE NEW KEY IS IN THIS RESPONSE AND NOWHERE ELSE. The row stores only its
 * sha256, so there is no second chance to read it and no query that can
 * recover it — which is the point of storing it that way, and is exactly what
 * makes this route necessary rather than optional.
 *
 * The old key stops working the moment this returns. That is the whole job of
 * a rotation, and it is stated on the button that calls it, because a server
 * integration posting purchases with the old key goes quiet immediately.
 */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const { id } = await ctx.params;
  // A non-uuid never reaches the `uuid` column: the membership lookup would
  // fail as a driver error instead of the 403 it means (CVL-25 / M4).
  if (!isUuid(id)) {
    return Response.json({ error: 'workspace not found' }, { status: 404 });
  }

  const authz = await authorizeWorkspace(req, id, 'owner');
  if (!authz.ok) return authErrorResponse(authz);

  const secretKey = await (await getDb()).rotateSecretKey(id);
  return Response.json({
    secret_key: secretKey,
    // Said in the payload as well as in the UI: whoever automates this must
    // not have to read our docs to learn that the previous key is now dead.
    notice:
      'This is the only time this key is shown. The previous secret key stopped working just now — update any server that posts with it.',
  });
}
