import { getDb } from '@convertlyft/db';
import { readAccount } from '../../../../lib/account';

/**
 * GET /api/workspaces/list — the authenticated account's workspaces (their
 * auth-bound memberships only), each with its first funnel and the caller's
 * role. Membership-scoped since CVL-64 / S1 — no account, no list.
 */
export async function GET(req: Request): Promise<Response> {
  const account = await readAccount(req);
  if (!account) {
    return Response.json({ error: 'authentication required' }, { status: 401 });
  }
  return Response.json(await (await getDb()).listWorkspacesForUser(account.userId));
}
