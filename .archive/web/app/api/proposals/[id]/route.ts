import {
  applyProposal,
  approveProposal,
  getDb,
  getProposal,
  rejectProposal,
  revertProposal,
  type ApplyOutcome,
} from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../lib/auth';
import { googleProposalAdapter } from '../../../../lib/proposal-adapter';
import { assertSameOrigin } from '../../../../lib/same-origin';

/**
 * POST /api/proposals/[id] — the owner acts on one proposal (CVL-119).
 *
 * Four actions on one route because they are one decision surface with one
 * authz rule: OWNER only, and only within the session's own workspace. A
 * proposal id belonging to another tenant answers 404 — never 403, which
 * would confirm the row exists.
 *
 * apply and revert are idempotent on the proposal id. A repeat call returns
 * 200 with the stored result and `replayed: true`, and performs no second
 * vendor write; the store's lock and state-check are what guarantee that,
 * not this route.
 */

const ACTIONS = ['approve', 'reject', 'apply', 'revert'] as const;
type Action = (typeof ACTIONS)[number];

function isAction(value: unknown): value is Action {
  return typeof value === 'string' && (ACTIONS as readonly string[]).includes(value);
}

/** Outcome → HTTP. Only `stale` and the failures carry an owner-facing
 *  note, which the client re-reads from the row rather than trusting here. */
function statusFor(outcome: Extract<ApplyOutcome, { ok: false }>): number {
  switch (outcome.reason) {
    case 'not_found':
      return 404;
    case 'in_flight':
      return 409;
    case 'illegal_state':
      return 409;
    case 'stale':
      return 409;
    // We could not read the provider — transient by nature, and distinct
    // from drift, which is a fact about the account.
    case 'unreadable':
      return 503;
    case 'vendor_failed':
      return 502;
  }
}

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const authz = await authorizeSessionWorkspace(req, 'tasks');
  if (!authz.ok) return authErrorResponse(authz);

  const body = (await req.json().catch(() => null)) as { action?: unknown } | null;
  if (!isAction(body?.action)) {
    return Response.json(
      { error: `action must be one of: ${ACTIONS.join(', ')}` },
      { status: 400 },
    );
  }

  const { id } = await ctx.params;
  const db = (await getDb()).rawDriver();

  // Existence is checked inside the workspace, so another tenant's id is
  // indistinguishable from a typo — which is the point.
  if (!(await getProposal(db, authz.workspaceId, id))) {
    return Response.json({ error: 'proposal not found' }, { status: 404 });
  }

  if (body.action === 'approve' || body.action === 'reject') {
    const move =
      body.action === 'approve'
        ? await approveProposal(db, authz.workspaceId, id)
        : await rejectProposal(db, authz.workspaceId, id);
    if (!move) {
      const row = await getProposal(db, authz.workspaceId, id);
      return Response.json(
        { error: 'proposal is no longer awaiting a decision', status: row?.status },
        { status: 409 },
      );
    }
    return Response.json({ status: body.action === 'approve' ? 'approved' : 'rejected' });
  }

  const adapter = googleProposalAdapter(authz.workspaceId);
  const outcome =
    body.action === 'apply'
      ? await applyProposal(db, authz.workspaceId, id, adapter)
      : await revertProposal(db, authz.workspaceId, id, adapter);

  if (!outcome.ok) {
    const row = await getProposal(db, authz.workspaceId, id);
    return Response.json(
      // owner_note is plain language by construction; vendor_error never
      // leaves the database on this path.
      { error: outcome.reason, status: row?.status, owner_note: row?.owner_note ?? null },
      { status: statusFor(outcome) },
    );
  }
  return Response.json({
    status: body.action === 'apply' ? 'applied' : 'reverted',
    replayed: outcome.replayed,
    result: outcome.result,
  });
}
