import { connectionCheck, getDb } from '@convertlyft/db';
import { authErrorResponse, authorizeNamedWorkspace } from '../../../../lib/auth';

/**
 * GET /api/tokens/check?ws=&since= — "Check connection" on Connect your AI
 * (CVL-388 S29). The page keeps the moment the button was pressed and
 * re-reads this every few seconds for up to 10 minutes; each AI app shows as
 * signed in once its token exists, and connected once it has made a
 * call since then (the token's last use; the dashboard role never reads api_audit). A read, gated like the token
 * list: any member of the workspace.
 */
const DAY_MS = 86_400_000;

export async function GET(req: Request): Promise<Response> {
  const authz = await authorizeNamedWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse(authz);

  const raw = new URL(req.url).searchParams.get('since') ?? '';
  const since = /^\d{4}-\d{2}-\d{2}T/.test(raw) ? new Date(raw) : null;
  if (since === null || Number.isNaN(since.getTime()) || Date.now() - since.getTime() > DAY_MS) {
    return Response.json({ error: 'since must be a timestamp from the last 24 hours' }, { status: 400 });
  }

  const apps = await connectionCheck((await getDb()).rawDriver(), authz.workspaceId, since);
  return Response.json({ since: since.toISOString(), apps });
}
