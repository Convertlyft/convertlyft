import { getDb, listProposals, type ProposalStatus, PROPOSAL_STATUSES } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../lib/auth';
import { bearerPresent, redirectToTool } from '../../../lib/tool-route';

/**
 * GET /api/proposals — the owner's approval queue (CVL-119).
 *
 * Default view is what needs a decision. `?status=` narrows it, validated
 * against the vocabulary rather than passed through.
 *
 * `vendor_error` is deliberately NOT in the response: raw vendor strings are
 * for the platform owner, and a site owner reads `owner_note` instead.
 */
export async function GET(req: Request): Promise<Response> {
  // The spec-declared mirror of `cvl_proposals_list` for a credential.
  if (bearerPresent(req)) return redirectToTool(req, 'cvl_proposals_list');
  const authz = await authorizeSessionWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse(authz);

  const requested = new URL(req.url).searchParams.getAll('status');
  const unknown = requested.filter((s) => !PROPOSAL_STATUSES.includes(s as ProposalStatus));
  if (unknown.length > 0) {
    return Response.json({ error: `unknown status: ${unknown.join(', ')}` }, { status: 400 });
  }
  const statuses = (requested.length > 0 ? requested : ['queued_for_approval']) as ProposalStatus[];

  const db = (await getDb()).rawDriver();
  const rows = await listProposals(db, authz.workspaceId, statuses);
  return Response.json({
    proposals: rows.map((row) => ({
      id: row.id,
      status: row.status,
      title: row.title,
      fix_identity: row.fix_identity,
      owner_note: row.owner_note,
      created_at: row.created_at,
    })),
  });
}
