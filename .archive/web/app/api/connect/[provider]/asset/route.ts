import { getDb, listConnections, setConnectionAsset } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../../lib/auth';
import { isConnectProvider, type ConnectProvider } from '../../../../../lib/connect-channels';
import { isNativeProvider, type NativeProvider } from '../../../../../lib/connect-native';
import { enumerateAssets } from '../../../../../lib/connect-assets';
import { pipedreamEnvironment } from '../../../../../lib/pipedream';
import { assertSameOrigin } from '../../../../../lib/same-origin';

/**
 * Connect S3 (CVL-125) — asset selection for a connected channel.
 *
 * GET  answers the account's current assets (fresh from Google via the proxy)
 *      plus the current pick — what the card's "choose which one belongs to
 *      this site" step renders.
 * POST stores a pick, validated against a FRESH enumeration so the row can
 *      only ever name an asset the connected account really exposes. The same
 *      POST is the Change action — re-running selection needs no new consent.
 *
 * Owner-only, both verbs: the choices call reads the customer's Google data,
 * and the pick decides what every operator run acts on.
 */

interface ResolvedRow {
  ok: true;
  provider: ConnectProvider | NativeProvider;
  workspaceId: string;
  accountId: string;
  assetRef: string | null;
}

async function resolveConnectedRow(
  req: Request,
  provider: string,
): Promise<ResolvedRow | { ok: false; response: Response }> {
  // CVL-15: native providers pick an asset through this same route. The card,
  // the fresh-enumeration validation and the "Change" action are reused as
  // they stand — a second picker for one more provider is the duplication the
  // ticket's own wording rules out.
  if (!isConnectProvider(provider) && !isNativeProvider(provider)) {
    return { ok: false, response: Response.json({ error: 'unknown provider' }, { status: 404 }) };
  }
  const authz = await authorizeSessionWorkspace(req, 'connections');
  if (!authz.ok) return { ok: false, response: authErrorResponse(authz) };

  const db = (await getDb()).rawDriver();
  const rows = await listConnections(db, authz.workspaceId, pipedreamEnvironment());
  const row = rows.find((r) => r.provider === provider);
  // `account_ref` rather than `pipedream_account_id` (CVL-15): the generic
  // column holds whichever id this row's custody path uses, and a native row
  // has no Pipedream account at all.
  if (row?.status !== 'connected' || !row.account_ref) {
    return { ok: false, response: Response.json({ error: 'not_connected' }, { status: 409 }) };
  }
  return {
    ok: true,
    provider,
    workspaceId: authz.workspaceId,
    accountId: row.account_ref,
    assetRef: row.asset_ref,
  };
}

export async function GET(
  req: Request,
  ctx: { params: Promise<{ provider: string }> },
): Promise<Response> {
  const { provider } = await ctx.params;
  const resolved = await resolveConnectedRow(req, provider);
  if (!resolved.ok) return resolved.response;

  try {
    const choices = await enumerateAssets(resolved.workspaceId, resolved.provider, resolved.accountId);
    return Response.json({ asset_ref: resolved.assetRef, choices });
  } catch {
    // Typed and honest: Google refused the list (a GBP data grant still
    // pending, an outage). The card says so; nothing here flips state.
    return Response.json({ error: 'assets_unavailable' }, { status: 502 });
  }
}

export async function POST(
  req: Request,
  ctx: { params: Promise<{ provider: string }> },
): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const { provider } = await ctx.params;
  const resolved = await resolveConnectedRow(req, provider);
  if (!resolved.ok) return resolved.response;

  const body = (await req.json().catch(() => null)) as { asset_ref?: unknown } | null;
  const assetRef = body?.asset_ref;
  if (typeof assetRef !== 'string' || !assetRef || assetRef.length > 512) {
    return Response.json({ error: 'invalid_asset' }, { status: 400 });
  }

  let choice: { id: string; label: string } | undefined;
  try {
    const choices = await enumerateAssets(resolved.workspaceId, resolved.provider, resolved.accountId);
    choice = choices.find((c) => c.id === assetRef);
  } catch {
    return Response.json({ error: 'assets_unavailable' }, { status: 502 });
  }
  if (!choice) {
    // Only an asset the connected account really exposes may be stored.
    return Response.json({ error: 'invalid_asset' }, { status: 400 });
  }

  const db = (await getDb()).rawDriver();
  const stored = await setConnectionAsset(
    db,
    resolved.workspaceId,
    provider,
    pipedreamEnvironment(),
    choice.id,
    choice.label,
    resolved.accountId,
  );
  if (!stored) {
    // The account-guarded write matched nothing: a reconnect rebound the row
    // mid-request. Never claim success for a write that did not land.
    return Response.json({ error: 'not_connected' }, { status: 409 });
  }
  return Response.json({ asset_ref: choice.id, asset_label: choice.label });
}
