import { getDb } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../../lib/auth';
import { buildNarrative, licensedNarrative } from '../../../../../lib/session-narrative';

/**
 * GET /api/sessions/[session_id]/timeline — CVL-156 S5.
 *
 * CVL-257 — NO PRODUCTION CALLER, and CVL-262 is the ticket that answers it.
 * Nothing fetches this: the replay player asks for
 * `/api/sessions/${sessionId}/replay` and never `/timeline`, and no other file
 * under `apps/web/app` names it. It is built, tested and rendered by no
 * screen. Which surface hosts it is a product decision, not a lane's — every
 * new surface lands inside the v9 framework (CVL-202), so inventing one here
 * would fail review even if the fetch were right.
 *
 * The one surface that answers "what did this person actually do?" without an
 * engineer. Reconstructed server-side from stored event rows; the tracker
 * gains nothing for it.
 *
 * Authz: the workspace comes from the caller's session, never from the
 * request. A session id belonging to another tenant is resolved inside that
 * workspace, misses, and returns the SAME 404 as an id that exists nowhere —
 * so the endpoint cannot be used to test whether a session id is real. 403
 * would itself be the disclosure.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ session_id: string }> },
): Promise<Response> {
  const authz = await authorizeSessionWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse(authz);

  const { session_id: sessionId } = await params;
  const timeline = await (await getDb()).sessionTimeline(authz.workspaceId, sessionId);
  if (!timeline) return Response.json({ error: 'not found' }, { status: 404 });

  return Response.json({
    ...timeline,
    narrative: licensedNarrative(
      buildNarrative(timeline.steps, timeline.truncated),
      timeline.steps,
    ),
    // Every figure here is read straight off a stored event row. Nothing on
    // this surface is modelled, and the field says so rather than leaving the
    // reader to assume it either way.
    evidence_class: 'measured' as const,
  });
}
