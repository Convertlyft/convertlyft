import { getDb, isCleanLine, isUuid } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../lib/auth';
import { assertSameOrigin } from '../../../../lib/same-origin';

/**
 * PATCH /api/stages/[id] — rename a stage. Historical events keep stage_id,
 * so renaming never orphans attribution. Account + owner role (writes are
 * owner-only, CVL-64 / S1) + same-origin (CSRF guard); a stage outside the
 * caller's workspace is a 404.
 */
export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const authz = await authorizeSessionWorkspace(req, 'experiments');
  if (!authz.ok) {
    return authErrorResponse(authz);
  }
  const sessionWorkspaceId = authz.workspaceId;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  const name =
    typeof (body as { name?: unknown })?.name === 'string'
      ? (body as { name: string }).name.trim()
      : '';
  // One line, no control characters (CVL-25 / M4): a stage name is drawn on
  // the funnel, and a NUL in it 500'd the write.
  if (!isCleanLine(name, 60)) {
    return Response.json(
      { errors: [{ field: 'name', message: 'must be one line of 1-60 characters' }] },
      { status: 400 },
    );
  }

  const { id } = await ctx.params;
  // The stage lookup compares against a `uuid` column — a malformed id is the
  // 404 this handler already has for a stage outside the caller's workspace.
  if (!isUuid(id)) {
    return Response.json({ error: 'stage not found' }, { status: 404 });
  }
  const db = await getDb();
  const lookup = await db.getStageWithWorkspace(id);
  if (!lookup || lookup.workspaceId !== sessionWorkspaceId) {
    return Response.json({ error: 'stage not found' }, { status: 404 });
  }

  await db.renameStage(id, name);
  return Response.json({ stage_id: id, name });
}
