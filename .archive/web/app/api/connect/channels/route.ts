import { getDb } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../lib/auth';
import { channelsPayload, reconcileChannels } from '../../../../lib/connect-channels';

/**
 * GET /api/connect/channels — the channel catalog for the session workspace
 * (Connect S1, CVL-123). Members may read: connection STATUS is a fact about
 * the workspace, not a credential (the schema holds no tokens to leak).
 *
 * `?refresh=true` runs a reconciliation against Pipedream's accounts list
 * first — debounced to one SUCCESSFUL list per workspace per short window
 * (lib/connect-channels owns the constant; a failed list earns no debounce),
 * and guarded so a failed list transitions NOTHING and answers with the rows
 * as stored plus `stale: true`. The default read never leaves this database.
 */
export async function GET(req: Request): Promise<Response> {
  const authz = await authorizeSessionWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse(authz);

  const db = (await getDb()).rawDriver();
  let stale = false;
  if (new URL(req.url).searchParams.get('refresh') === 'true') {
    stale = (await reconcileChannels(db, authz.workspaceId)).stale;
  }
  const channels = await channelsPayload(db, authz.workspaceId);
  return Response.json(stale ? { channels, stale: true } : { channels });
}
