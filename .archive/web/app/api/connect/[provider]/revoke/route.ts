import { getDb } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../../lib/auth';
import { isConnectProvider, revokeChannel, revokeNativeChannel } from '../../../../../lib/connect-channels';
import { isNativeProvider } from '../../../../../lib/connect-native';
import { assertSameOrigin } from '../../../../../lib/same-origin';

/**
 * POST /api/connect/[provider]/revoke — the owner takes a channel back
 * (Connect S1, CVL-123).
 *
 * The ROW flips first and is the authority: from this response on, the
 * product treats the channel as disconnected no matter what Pipedream says.
 * Then every Pipedream account for the pair is deleted; a delete that cannot
 * be confirmed is parked on the row, reported here as
 * `revoke_incomplete: true`, and retried by the next reconciliation — an
 * unfinished revoke is surfaced, never silently forgotten.
 */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ provider: string }> },
): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const { provider } = await ctx.params;
  const native = isNativeProvider(provider);
  if (!isConnectProvider(provider) && !native) {
    return Response.json({ error: 'unknown provider' }, { status: 404 });
  }

  const authz = await authorizeSessionWorkspace(req, 'connections');
  if (!authz.ok) return authErrorResponse(authz);

  const db = (await getDb()).rawDriver();
  if (native) {
    // CVL-15: nothing to park and nothing to retry — and `removal_url` rather
    // than a claim that the App is gone, because taking it off their GitHub
    // account is theirs to do and we will not say otherwise.
    const outcome = await revokeNativeChannel(db, authz.workspaceId, provider);
    return Response.json({ status: 'disconnected', ...outcome });
  }
  const { revoke_incomplete } = await revokeChannel(db, authz.workspaceId, provider as never);
  return Response.json({ status: 'disconnected', revoke_incomplete });
}
