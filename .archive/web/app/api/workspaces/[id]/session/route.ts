import { getDb } from '@convertlyft/db';
import { authErrorResponse, authorizeWorkspace } from '../../../../../lib/auth';
import { assertSameOrigin } from '../../../../../lib/same-origin';
import { sessionCookieHeader } from '../../../../../lib/session';

/**
 * POST /api/workspaces/[id]/session — the workspace "switch": re-issue the
 * signed session cookie pointing at the chosen workspace. 404 for unknown
 * ids. Same-origin guard since it mutates the caller's session state.
 * Auth (CVL-64 / S1): verified account + membership in the TARGET workspace
 * (read-only members may switch to view; the selector grants nothing by
 * itself — every gated endpoint re-checks membership).
 */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const { id } = await ctx.params;
  if (!(await (await getDb()).getWorkspaceBundle(id))) {
    return Response.json({ error: 'workspace not found' }, { status: 404 });
  }
  const authz = await authorizeWorkspace(req, id, 'member');
  if (!authz.ok) {
    return authErrorResponse(authz);
  }
  return Response.json(
    { workspace_id: id },
    { status: 200, headers: { 'set-cookie': sessionCookieHeader(id) } },
  );
}
