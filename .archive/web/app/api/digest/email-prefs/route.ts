import { getDb, isSubscribedToDigestEmail, setDigestEmailSubscription } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../lib/auth';
import { assertSameOrigin } from '../../../../lib/same-origin';

/**
 * The digest email switch for the signed-in member (CVL-76 / T1).
 *
 * ALWAYS THE CALLER'S OWN ROW. The body carries no user id and the query
 * carries no user id: the account cookie decides whose preference is read and
 * written, so there is nothing here that could turn off somebody else's mail.
 *
 * WHICH IS WHY A READ-ONLY MEMBER GETS 200 ON THE WRITE. Every other write
 * this product ships changes the workspace and is owner-only; this one changes
 * only what lands in the caller's own inbox, and a member who cannot stop mail
 * they are receiving has been handed a problem, not a permission model. The
 * workspace-level write in this batch — the change marker — stays owner-only.
 */

export async function GET(req: Request): Promise<Response> {
  const authz = await authorizeSessionWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse(authz);

  const db = (await getDb()).rawDriver();
  return Response.json({
    subscribed: await isSubscribedToDigestEmail(db, authz.workspaceId, authz.account.userId),
  });
}

export async function POST(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const authz = await authorizeSessionWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse(authz);

  let body: { subscribed?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }
  if (typeof body.subscribed !== 'boolean') {
    return Response.json({ error: 'subscribed must be true or false' }, { status: 400 });
  }

  const db = (await getDb()).rawDriver();
  await setDigestEmailSubscription(
    db,
    authz.workspaceId,
    authz.account.userId,
    body.subscribed,
    new Date().toISOString(),
  );
  return Response.json({ subscribed: body.subscribed });
}
