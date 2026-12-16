import { clearRevokeRequested, getDb } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../../lib/auth';
import { GATED_PROVIDERS, isConnectProvider } from '../../../../../lib/connect-channels';
import { getPipedreamClient, pipedreamEnvironment } from '../../../../../lib/pipedream';
import { assertSameOrigin } from '../../../../../lib/same-origin';

/**
 * POST /api/connect/[provider]/link — mint a Pipedream Connect link for the
 * session workspace (Connect S1, CVL-123). Owner-only: opening the door to a
 * customer's Google account is the workspace's most consequential write.
 *
 * MINTING NEVER CREATES OR TRANSITIONS A ROW. A link handed out may be
 * abandoned, denied, or left to expire, and none of those outcomes should
 * leave a trace — the connections row appears only when a reconciliation
 * SEES the account. The one thing a successful mint does write is lifting
 * an unresolved revoke stamp for the pair (this route is the chosen seam:
 * reconciliation refuses to bind while the stamp is set, so waiting for a
 * bind to clear it would deadlock the reconnect).
 *
 * external_user_id is the workspace id, exactly: the workspace owns the
 * connection, and whoever holds the owner seat later inherits it.
 */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ provider: string }> },
): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const { provider } = await ctx.params;
  if (!isConnectProvider(provider)) {
    return Response.json({ error: 'unknown provider' }, { status: 404 });
  }
  // CVL-17 — a gated provider is fully built and still not pressable, because
  // it waits on a registration only the account owner can make. The card
  // already offers nothing to press; this is the same answer at the boundary,
  // so a caller going round the card gets our word instead of a Pipedream link
  // that dead-ends on a client nobody attached. NOT 404: the provider is real
  // and the catalog says so in the same breath.
  if (GATED_PROVIDERS.has(provider)) {
    return Response.json({ error: 'not_available_yet' }, { status: 409 });
  }

  const authz = await authorizeSessionWorkspace(req, 'connections');
  if (!authz.ok) return authErrorResponse(authz);

  try {
    const minted = await getPipedreamClient().mintConnectToken(authz.workspaceId);
    // The owner opening the door again ends any unresolved revoke: the
    // account the new consent creates may bind on the next reconciliation.
    const db = (await getDb()).rawDriver();
    await clearRevokeRequested(db, authz.workspaceId, provider, pipedreamEnvironment());
    // The Connect Link page needs to be told WHICH app the person is
    // consenting to — without the slug it lands on an app picker.
    const url = new URL(minted.connect_link_url);
    url.searchParams.set('app', provider);
    return Response.json({ url: url.toString(), expires_at: minted.expires_at });
  } catch {
    // Typed and retryable: the card offers Connect again, and no state moved.
    return Response.json({ error: 'mint_failed' }, { status: 502 });
  }
}
