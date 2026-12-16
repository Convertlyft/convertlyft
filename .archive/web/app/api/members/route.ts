import {
  EMAIL_ERROR,
  getDb,
  isEmail,
  isWorkspacePerson,
  listPendingInvites,
  listWorkspacePeople,
  removeMemberSeat,
  revokePendingInvite,
} from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../lib/auth';
import { invitePath } from '../../../lib/invite-link';
import { assertSameOrigin } from '../../../lib/same-origin';

/**
 * /api/members — the People panel behind Settings (CVL-80 / T5).
 *
 * GET    who holds a seat here, plus the invites nobody has claimed yet.
 * POST   invite an email to a READ-ONLY seat (owner only).
 * DELETE take a seat or an unclaimed invite back (owner only).
 *
 * Every method is scoped to the cvl_session workspace, never to an id the
 * caller sends, so one account's Settings screen can only ever describe the
 * workspace it is looking at. Reads are open to members (they can see who
 * else is on the workspace); every write is owner-only, matching the role
 * matrix S1 shipped.
 *
 * THE INVITE IS A LINK AGAIN, and this time it grants what it promises. T5
 * claimed an invite on the ADDRESS alone, which meant no proof of mailbox
 * control anywhere in the flow — whoever registered the address first took the
 * seat, and the real teammate was locked out of their own address for good
 * (CVL-25 / H2). POST therefore returns the invite path once, for the owner to
 * pass to the person they invited; the claim needs that token AND the address
 * it was written for. The tracer-bullet link this restores was different in the
 * way that mattered: it created an email-only membership row that granted
 * nothing at all.
 *
 * The token is returned to OWNERS ONLY. A read-only member can see WHO is
 * pending — that is the panel's job — but a member holding another member's
 * unclaimed invite token is a credential they were not given.
 *
 * One identifier throughout: the email the owner typed. A seat and a later
 * invite for the same person are removed together, because removing only one
 * of them lets access quietly come back on the next claim.
 */

async function readEmail(req: Request): Promise<string> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return '';
  }
  const raw = (body as { email?: unknown } | null)?.email;
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

export async function GET(req: Request): Promise<Response> {
  const authz = await authorizeSessionWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse(authz);

  const db = (await getDb()).rawDriver();
  const [members, pending] = await Promise.all([
    listWorkspacePeople(db, authz.workspaceId),
    listPendingInvites(db, authz.workspaceId),
  ]);
  return Response.json({
    // Who is asking, so the view knows whether to draw the controls at all
    // rather than offering a read-only member buttons that would 403.
    you: { user_id: authz.account.userId, role: authz.role },
    members,
    // The token is the invite's whole proof, so it is an OWNER's to hold and
    // to pass on. A member sees that someone is pending and nothing more.
    pending: pending.map(({ email, created_at, token }) => ({
      email,
      created_at,
      ...(authz.role === 'owner' ? { invite_path: invitePath(token) } : {}),
    })),
  });
}

export async function POST(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const authz = await authorizeSessionWorkspace(req, 'team');
  if (!authz.ok) return authErrorResponse(authz);

  const email = await readEmail(req);
  if (!isEmail(email)) {
    return Response.json({ errors: [{ field: 'email', message: EMAIL_ERROR }] }, { status: 400 });
  }

  const db = await getDb();
  if (await isWorkspacePerson(db.rawDriver(), authz.workspaceId, email)) {
    return Response.json(
      { errors: [{ field: 'email', message: 'already has a seat on this workspace' }] },
      { status: 409 },
    );
  }

  // Idempotent per (workspace, email) while pending — inviting twice is one
  // invite and ONE link, not two rows for the owner to clean up and not a
  // second token that quietly supersedes the one already passed on.
  const invite = await db.createOrGetPendingInvite(authz.workspaceId, email);
  return Response.json(
    {
      email: invite.email,
      created_at: invite.created_at,
      // What the owner sends them. Relative on purpose: the origin belongs to
      // whatever host served this page, not to a constant in the server.
      invite_path: invitePath(invite.token),
    },
    { status: 201 },
  );
}

export async function DELETE(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const authz = await authorizeSessionWorkspace(req, 'team');
  if (!authz.ok) return authErrorResponse(authz);

  const email = await readEmail(req);
  if (!isEmail(email)) {
    return Response.json({ errors: [{ field: 'email', message: EMAIL_ERROR }] }, { status: 400 });
  }

  const db = (await getDb()).rawDriver();
  const seatRemoved = await removeMemberSeat(db, authz.workspaceId, email);
  const inviteRevoked = await revokePendingInvite(db, authz.workspaceId, email);

  if (!seatRemoved && !inviteRevoked) {
    return Response.json({ error: 'no seat or invite to remove' }, { status: 404 });
  }
  return new Response(null, { status: 204 });
}
