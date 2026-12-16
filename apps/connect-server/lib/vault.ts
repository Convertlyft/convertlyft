import {
  listConnections,
  markNeedsReauth,
  recordConnectionUsage,
  touchConnectionOk,
  type ConnectEnvironment,
  type PgDriver,
} from './connections-store.ts';
import { nativeCredentials, type MintOptions } from './connect-native.ts';
import { randomUUID } from 'node:crypto';
import { ProxyUpstreamError } from './google-transport.ts';

/**
 * vault.credentials — the ONE seam that classifies a connection row for an
 * operator run, in BOTH custodies this service serves.
 *
 *   vaultCredentials    NATIVE (github): mints an installation token from the
 *                       App's private key, cached in memory, never persisted.
 *   brokeredCredentials PIPEDREAM (the Google providers): never fetches a
 *                       token — the Connect Proxy is the read path, so the
 *                       "credentials" handed down are the account BINDING the
 *                       proxy acts for. See the function's own comment for why
 *                       include_credentials is never called here.
 *
 * THE MAPPING IS CLOSED — the same five outcomes the old vault answered:
 *
 *   credentials     the row is connected, an asset is picked, and the
 *                   credential (minted token / account binding) resolved.
 *                   last_ok_at advances and ONE kind='retrieval' usage row lands.
 *   needs_selection the row is connected but no asset is picked. NEVER
 *                   credentials without one — an operator acting on the wrong
 *                   Search Console property (or repository) is the bug this
 *                   status exists to prevent.
 *   needs_reauth    the row already says so, or the credential step was
 *                   refused with a status POSITIVELY identified as the
 *                   owner's own action (native: 403/404 — see connect-native
 *                   for why 401 is NOT one; brokered: isProxyAuthError's
 *                   status-gated names). Side-effect: the row flips.
 *   disconnected    no row for the pair in THIS environment, or a
 *                   disconnected row.
 *   unavailable     EVERYTHING else. needs_reauth is never the default bucket:
 *                   a vendor outage must not read as a revocation.
 *
 * Resolution matches ONE environment only (CONNECT_ENVIRONMENT, default
 * `production` — the value prod rows carry): a development row is invisible
 * here and vice versa.
 */

export type VaultCredentialsResult =
  | {
      status: 'credentials';
      credentials: Record<string, unknown>;
      asset_ref: string;
      retrieval_id: string;
    }
  | { status: 'needs_selection' }
  | { status: 'needs_reauth' }
  | { status: 'disconnected' }
  | { status: 'unavailable' };

export async function vaultCredentials(
  db: PgDriver,
  workspaceId: string,
  environment: ConnectEnvironment,
  opts: MintOptions = {},
): Promise<VaultCredentialsResult> {
  const rows = await listConnections(db, workspaceId, environment);
  const row = rows.find((r) => r.provider === 'github');

  if (!row || row.status === 'disconnected') return { status: 'disconnected' };
  if (row.status === 'needs_reauth') return { status: 'needs_reauth' };

  // This service mints native credentials only. A brokered row is none of its
  // business — and must never be asked a native question.
  if (row.custody !== 'native') {
    console.error('[connect-vault] non-native github row', workspaceId);
    return { status: 'unavailable' };
  }
  return nativeCredentials(db, workspaceId, 'github', environment, row, opts);
}

/**
 * THE BROKERED BRANCH — the same closed five-outcome mapping for a
 * Pipedream-custody row (the Google providers).
 *
 * WHAT "credentials" MEANS HERE. The old app's brokered branch fetched OAuth
 * tokens through include_credentials and handed them to a direct transport.
 * This service's read path is the Pipedream Connect PROXY, which injects the
 * tenant's credentials server-side — so a token never enters this process,
 * include_credentials is never called, and the only thing an operator run
 * needs from the vault is the BINDING: which Pipedream account id the proxy
 * should act for. `credentials` therefore carries `{ account_id }` — opaque
 * to callers, exactly as upstream's object was — and `account_ref` on a
 * brokered row IS that id (bindConnection writes both columns).
 *
 * Auth failures surface from the proxy read itself, not from a credentials
 * fetch: the data routes catch a ProxyUpstreamError, run it through
 * `isProxyAuthError`, and flip the row with the account guard — the lazy
 * equivalent of the old branch's markNeedsReauth on an auth-class retrieval
 * error, one hop later in the same closed mapping.
 */
export async function brokeredCredentials(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: ConnectEnvironment,
): Promise<VaultCredentialsResult> {
  const rows = await listConnections(db, workspaceId, environment);
  const row = rows.find((r) => r.provider === provider);

  if (!row || row.status === 'disconnected') return { status: 'disconnected' };
  if (row.status === 'needs_reauth') return { status: 'needs_reauth' };

  if (row.custody !== 'pipedream') {
    console.error('[connect-vault] non-pipedream brokered row', provider, workspaceId);
    return { status: 'unavailable' };
  }
  // Falsy, not just null: '' names nothing an operator could act on either.
  if (!row.asset_ref) return { status: 'needs_selection' };
  if (!row.account_ref) {
    // A connected brokered row is always bound (bindConnection is the only
    // writer of connected) — an unbound one is corrupt state.
    console.error('[connect-vault] connected brokered row without an account id', provider, workspaceId);
    return { status: 'unavailable' };
  }

  const retrievalId = randomUUID();
  await touchConnectionOk(db, workspaceId, provider, environment);
  await recordConnectionUsage(db, workspaceId, provider, 'retrieval', retrievalId);
  return {
    status: 'credentials',
    credentials: { account_id: row.account_ref },
    asset_ref: row.asset_ref,
    retrieval_id: retrievalId,
  };
}

/**
 * The POSITIVE identifications of "the tenant revoked / the grant expired" on
 * a proxy read — substring matches on the vendor's error NAME (lowercased),
 * STATUS-GATED: a name only counts on a status that can actually mean auth
 * (400/401/403). 429 and 5xx are NEVER auth-class regardless of text, and
 * PERMISSION_DENIED is deliberately absent: on GBP it is the missing API
 * grant (the route's grant_pending state), and on GSC it means the account
 * lost sight of the property — neither of which a reconnect is guaranteed to
 * fix, so they are `unavailable`, not `needs_reauth`. The classifier's whole
 * discipline: needs_reauth is never the default bucket.
 */
const PROXY_AUTH_NAMES = ['invalid_grant', 'invalid_token', 'expired', 'revoked', 'reauth', 'unauthenticated'] as const;

export function isProxyAuthError(error: unknown): boolean {
  if (!(error instanceof ProxyUpstreamError)) return false;
  if (error.status !== 400 && error.status !== 401 && error.status !== 403) return false;
  const token = error.token.toLowerCase();
  return PROXY_AUTH_NAMES.some((name) => token.includes(name));
}

/** Flip a brokered row after an auth-class proxy error, guarded on the
 *  account the caller RESOLVED still being the bound one. */
export async function markBrokeredNeedsReauth(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: ConnectEnvironment,
  accountId: string,
): Promise<void> {
  await markNeedsReauth(db, workspaceId, provider, environment, accountId);
}
