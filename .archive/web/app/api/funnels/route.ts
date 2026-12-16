import { getDb } from '@convertlyft/db';
import { authErrorResponse, authenticateReader } from '../../../lib/auth';
import { composeFunnels } from '../../../lib/composers/funnels';

/**
 * GET /api/funnels — the funnels this credential may read.
 *
 * CVL-182. THE MISSING PRODUCER. `funnel_id` is required by
 * `/api/funnel-report`, `/api/funnel-report/drilldown` and
 * `/api/funnels/{id}/public-token`, and until this route existed **no
 * credential-reachable endpoint produced one**. The only way to learn an id
 * was to open the dashboard, which is exactly the property the MCP epic exists
 * to remove: an agent holding a valid token could call three funnel tools and
 * had nothing to call them with.
 *
 * Auth is the same reader model as every other report route — a `secret_key`
 * query param or a signed session cookie — so this adds no new door. Scope is
 * `reports:read`: listing funnel names is the same class of read as the
 * reports they key.
 *
 * The workspace comes from the CREDENTIAL, never from a parameter. There is no
 * `workspace_id` argument to point at someone else's tenant, which is why this
 * route needs no ownership check of its own.
 */

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const auth = await authenticateReader(req, url, 'reports:read');
  if (!auth.ok) {
    return authErrorResponse(auth);
  }

  // CVL-182 seam 3: the shaping moved to `lib/composers/funnels.ts` so the MCP
  // tool answering this same question reads one implementation rather than
  // repeating the cap, the stage count and the `truncated` arithmetic. That is
  // CVL-181's law, and `361-composer-parity` is what enforces it per tool.
  const db = await getDb();
  return Response.json(await composeFunnels(db, auth.workspaceId));
}
