import { getDb } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../lib/auth';
import { assertSameOrigin } from '../../../../lib/same-origin';

/**
 * POST /api/stages/reorder — body {funnel_id, stage_ids: [...]}. stage_ids
 * must be exactly the funnel's stage ids, each once; positions are rewritten
 * 1..n in the given order. Events keep stage_id — only positions change.
 * Account + owner role (writes are owner-only, CVL-64 / S1) + same-origin;
 * foreign funnel -> 404.
 */
export async function POST(req: Request): Promise<Response> {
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
  const funnelId =
    typeof (body as { funnel_id?: unknown })?.funnel_id === 'string'
      ? (body as { funnel_id: string }).funnel_id
      : null;
  const stageIds = (body as { stage_ids?: unknown })?.stage_ids;
  if (!funnelId || !Array.isArray(stageIds) || !stageIds.every((s) => typeof s === 'string')) {
    return Response.json(
      {
        errors: [
          { field: 'funnel_id', message: 'must be a string' },
          { field: 'stage_ids', message: 'must be an array of stage id strings' },
        ],
      },
      { status: 400 },
    );
  }

  const db = await getDb();
  const funnel = await db.getFunnelWithStages(funnelId);
  if (!funnel || funnel.workspace_id !== sessionWorkspaceId) {
    return Response.json({ error: 'funnel not found' }, { status: 404 });
  }

  const expected = new Set(await db.stageIdsOfFunnel(funnelId));
  const given = stageIds as string[];
  const isExactSet =
    given.length === expected.size &&
    new Set(given).size === given.length &&
    given.every((id) => expected.has(id));
  if (!isExactSet) {
    return Response.json(
      {
        errors: [
          {
            field: 'stage_ids',
            message: 'must list every stage of the funnel exactly once (no extras, no duplicates)',
          },
        ],
      },
      { status: 400 },
    );
  }

  await db.reorderStages(funnelId, given);
  return Response.json({ funnel_id: funnelId, stage_ids: given });
}
