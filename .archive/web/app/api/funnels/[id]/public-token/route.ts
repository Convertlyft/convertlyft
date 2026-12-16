import { getDb, isUuid, type FunnelRow, type Requirement, type StageRow } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../../lib/auth';
import { assertSameOrigin } from '../../../../../lib/same-origin';

/**
 * Manage a funnel's public share token. Account + membership (CVL-64 / S1)
 * + same-origin guard on the state-changing verbs; a funnel outside the
 * caller's workspace is a 404.
 *
 * POST   -> create/rotate, returns {token, public_url}   (owner-only)
 * DELETE -> revoke (204)                                  (owner-only)
 * GET    -> current active token (or null) for the share UI (any member)
 */

type Authz = { error: Response } | { error: null; funnel: FunnelRow & { stages: StageRow[] } };

async function authorize(req: Request, funnelId: string, required: Requirement): Promise<Authz> {
  const authz = await authorizeSessionWorkspace(req, required);
  if (!authz.ok) {
    return { error: authErrorResponse(authz) };
  }
  // CVL-25 / M4: `getFunnelWithStages` compares this against a `uuid` column —
  // a malformed id was a driver error, not the 404 below.
  if (!isUuid(funnelId)) {
    return { error: Response.json({ error: 'funnel not found' }, { status: 404 }) };
  }
  const funnel = await (await getDb()).getFunnelWithStages(funnelId);
  if (!funnel || funnel.workspace_id !== authz.workspaceId) {
    return { error: Response.json({ error: 'funnel not found' }, { status: 404 }) };
  }
  return { error: null, funnel };
}

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const { id } = await ctx.params;
  const auth = await authorize(req, id, 'experiments');
  if (auth.error) return auth.error;

  const token = await (await getDb()).createOrRotatePublicToken(id);
  return Response.json({ token: token.token, public_url: `/f/${token.token}` }, { status: 201 });
}

export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const { id } = await ctx.params;
  const auth = await authorize(req, id, 'experiments');
  if (auth.error) return auth.error;

  await (await getDb()).revokePublicToken(id);
  return new Response(null, { status: 204 });
}

export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await ctx.params;
  const auth = await authorize(req, id, 'member');
  if (auth.error) return auth.error;

  const token = await (await getDb()).getActivePublicToken(id);
  return Response.json(
    token ? { token: token.token, public_url: `/f/${token.token}` } : { token: null },
  );
}
