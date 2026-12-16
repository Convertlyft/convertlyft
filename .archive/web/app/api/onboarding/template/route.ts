import { getDb, type FunnelTemplate } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../lib/auth';
import { assertSameOrigin } from '../../../../lib/same-origin';

/**
 * POST /api/onboarding/template — the wizard's funnel-template picker
 * (CVL-66 / S2). Body: { template: 'ecommerce' | 'lead_gen' }. Seeds S3's
 * TEMPLATE_MAPPINGS (event mappings + path/session/secret-key rules) onto the
 * session workspace's funnel and records the choice on the workspace.
 *
 * Owner-only (PRD role matrix: every write this epic ships is owner-gated;
 * a read-only member gets 403) and same-origin guarded, like every other
 * cookie-authenticated state change. Re-picking is allowed — the wizard is
 * re-entered until the first event lands — and is forward-only: already
 * stored events are never re-resolved.
 */

const TEMPLATES: readonly FunnelTemplate[] = ['ecommerce', 'lead_gen'];

export async function POST(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const authz = await authorizeSessionWorkspace(req, 'experiments');
  if (!authz.ok) {
    return authErrorResponse(authz);
  }

  let template: unknown;
  try {
    ({ template } = (await req.json()) as { template?: unknown });
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }
  if (typeof template !== 'string' || !TEMPLATES.includes(template as FunnelTemplate)) {
    return Response.json(
      {
        errors: [
          { field: 'template', message: `must be one of: ${TEMPLATES.join(', ')}` },
        ],
      },
      { status: 400 },
    );
  }

  const seeded = await (await getDb()).applyFunnelTemplate(
    authz.workspaceId,
    template as FunnelTemplate,
  );
  if (!seeded) {
    return Response.json({ error: 'workspace has no funnel to seed' }, { status: 409 });
  }
  return Response.json({ template }, { status: 200 });
}
