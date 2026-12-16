import { AI_APP_CALLS_DAYS, AI_APP_CALLS_LIMIT, AiAppCallsTimeout, getDb, isUuid, listAiAppCalls, type AiAppCall } from '@convertlyft/db';
import { authErrorResponse, authorizeNamedWorkspace } from '../../../../lib/auth';
import { activityLine } from '../../../../lib/ai-app-activity';

/**
 * GET /api/tokens/activity?ws= — "What they did" in the AI apps room (CVL-910; owner, 14 Nov).
 *
 * The newest tool calls this site's connected AI apps made through the MCP door: when, which app, the tool's own
 * title, and a mark when the call did not end well. It says what an app ASKED FOR. It does not say what the app was
 * told: the arguments are kept only as a digest, and no line here carries a figure.
 *
 * A read, gated like the token list beside it: any member of the workspace (owner, 14 Nov: every member of the site
 * sees what its AI apps did). The rows come through dashboard.ai_app_calls (0592), which returns one workspace's
 * connected-app tool calls and nothing else of the audit log. The raw tool name is turned into words here and is not
 * in the answer.
 *
 * 400 bad_workspace for a `ws` that is missing or is not a workspace id, before anything reads it (a malformed id
 * would otherwise reach the membership read as a driver error).
 *
 * 503 not_available while the database has no such function yet. Never an empty list for that: an empty list would
 * read as "your AI apps did nothing". 504 timeout when the database cut the read off (listAiAppCalls bounds it on
 * the server); the page says the read failed and offers Try again.
 */
export async function GET(req: Request): Promise<Response> {
  if (!isUuid(new URL(req.url).searchParams.get('ws'))) return Response.json({ error: 'bad_workspace' }, { status: 400 });

  const authz = await authorizeNamedWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse(authz);

  let calls: AiAppCall[] | null;
  try {
    calls = await listAiAppCalls((await getDb()).rawDriver(), authz.workspaceId);
  } catch (error) {
    if (error instanceof AiAppCallsTimeout) return Response.json({ error: 'timeout' }, { status: 504 });
    throw error;
  }
  if (calls === null) return Response.json({ error: 'not_available' }, { status: 503 });
  return Response.json({ days: AI_APP_CALLS_DAYS, limit: AI_APP_CALLS_LIMIT, calls: calls.map((call) => activityLine(call)) });
}
