import { getDb } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../lib/auth';
import { assertSameOrigin } from '../../../../lib/same-origin';

/**
 * PATCH /api/issues/[fingerprint] — mark an issue resolved, or unresolve it
 * when it comes back (CVL-69 / S6, PRD story 25).
 *
 * The only write this slice ships, so it takes the same two gates every other
 * cookie-authenticated write takes: same-origin (the session cookie is
 * SameSite=None for the tracker, so CSRF is a real risk) and an account that
 * OWNS the session workspace. A read-only member gets 403, exactly like the
 * stage rename and reorder writes.
 *
 * The update is workspace-scoped, so a fingerprint copied from another tenant
 * is a 404 miss and never a cross-tenant write.
 */
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ fingerprint: string }> },
): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const authz = await authorizeSessionWorkspace(req, 'tasks');
  if (!authz.ok) return authErrorResponse(authz);

  let body: { resolved?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }
  if (typeof body.resolved !== 'boolean') {
    return Response.json({ error: 'resolved must be true or false' }, { status: 400 });
  }

  const { fingerprint } = await params;
  const updated = await (await getDb()).setIssueResolved(
    authz.workspaceId,
    fingerprint,
    body.resolved,
  );
  if (!updated) return Response.json({ error: 'issue not found' }, { status: 404 });

  return Response.json({ fingerprint, resolved: body.resolved });
}
