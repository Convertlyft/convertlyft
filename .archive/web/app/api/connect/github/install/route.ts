import { authErrorResponse, authorizeSessionWorkspace } from '../../../../../lib/auth';
import { createInstallState, installUrl } from '../../../../../lib/github-install';
import { assertSameOrigin } from '../../../../../lib/same-origin';

/**
 * POST /api/connect/github/install — where to send the owner (CVL-15).
 *
 * OWNER ONLY, for the reason `connect/[provider]/link` is: granting write
 * access to the code that runs a customer's site is the most consequential
 * thing anyone can do from this dashboard, and a read-only seat cannot do it.
 *
 * MINTING NEVER CREATES A ROW, exactly as the Pipedream link route does not.
 * A person may open GitHub's screen and close it; the connections row appears
 * only when the callback confirms an installation actually happened.
 *
 * We never send GitHub a repository list and never receive one here. The
 * person picks the repositories on GitHub's own screen, in their own account,
 * and can change or revoke that selection there without us.
 */
export async function POST(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const authz = await authorizeSessionWorkspace(req, 'connections');
  if (!authz.ok) return authErrorResponse(authz);

  const state = createInstallState(authz.workspaceId, Date.now());
  const url = state === null ? null : installUrl(state);
  if (url === null) {
    // Our own missing configuration, and said as such: the owner did nothing
    // wrong and there is nothing for them to retry.
    return Response.json({ error: 'github_app_not_configured' }, { status: 503 });
  }
  return Response.json({ url });
}
