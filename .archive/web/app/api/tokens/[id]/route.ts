import { getDb, isUuid, revokeApiToken } from '@convertlyft/db';
import { authErrorResponse, authorizeNamedWorkspace } from '../../../../lib/auth';
import { assertSameOrigin } from '../../../../lib/same-origin';

/**
 * DELETE /api/tokens/[id] — revoke (CVL-176 / S5).
 *
 * ONE CALL LATER, THE INTEGRATION IS DEAD. `revokeApiToken` stamps
 * `revoked_at`, and `verifyApiToken` reads that column on every single request
 * — there is no cache in front of it — so the next call the holder makes gets
 * `401 token_revoked` whatever it was doing a second earlier. That is the
 * ticket's second criterion and it is pinned by `212-token-routes.test.ts`.
 *
 * `revokeApiToken` keys on (id, workspace_id), so a token belonging to another
 * workspace matches nothing and returns false — answered as 404, the same
 * answer an id that never existed gets. A caller cannot use this route to
 * learn that some other tenant holds a given token id.
 *
 * OWNER ONLY, changed from `member` by owner decision 2026-08-27.
 *
 * The carve-out this replaces was deliberate and its reason was real: "a
 * teammate who spots a leaked token at 2am should not have to find the owner."
 * What it cost was the rule — `member` is READ ONLY, and revoking is a write.
 * A role that is read-only except for the one write somebody argued for is not
 * a role, it is a list of exceptions, and the next exception is always as
 * well-argued as this one was.
 *
 * The 2am case is not dropped, it moves: `POST /api/tokens/[id]/flag` is
 * member-reachable, marks the row suspicious in a way the owner sees on the
 * surface that offers revoke, and grants no revoke. A teammate can still act at
 * 2am; what they can no longer do is kill a working integration alone.
 */
export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  // `?ws=` or the session cookie — the dashboard sends the former (it never
  // mints a `cvl_session`), and until it was accepted here every Revoke press
  // on production was a 401.
  const authz = await authorizeNamedWorkspace(req, 'api_access');
  if (!authz.ok) return authErrorResponse(authz);

  const { id } = await ctx.params;
  // A non-uuid never reaches the `uuid` column — otherwise the delete fails as
  // a driver error rather than as the 404 it means (the CVL-25 / M4 shape).
  if (!isUuid(id)) return Response.json({ error: 'token not found' }, { status: 404 });

  const driver = (await getDb()).rawDriver();
  const revoked = await revokeApiToken(driver, authz.workspaceId, id);
  if (!revoked) return Response.json({ error: 'token not found' }, { status: 404 });
  return Response.json({ revoked: true });
}
