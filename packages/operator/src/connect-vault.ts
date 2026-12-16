// Enforces the module's one non-negotiable: provider credentials pass through
// server memory only. `server-only` resolves to an empty module in Next's
// server layer and throws anywhere else, so an accidental import from a
// client component is a build failure, not credentials shipped to a browser.
import { randomUUID } from 'node:crypto';
import {
  getDb,
  listConnections,
  markNeedsReauth,
  recordConnectionUsage,
  touchConnectionOk,
} from '@convertlyft/db';
import { getPipedreamClient, pipedreamEnvironment, PipedreamRetrievalError } from './pipedream';
import type { ConnectProvider } from './connect-channels';
import { isNativeProvider, nativeCredentials, type NativeProvider } from './connect-native';

/**
 * Connect S2 (CVL-124, PRD CVL-122) — vault.credentials, the ONE seam that
 * hands provider credentials to an operator run. Credentials live at
 * Pipedream; this module fetches them fresh per call, meters the success, and
 * never stores or logs a value.
 *
 * THE MAPPING IS CLOSED — five outcomes and nothing else:
 *
 *   credentials     the row is connected, an asset is picked, and Pipedream
 *                   served the credentials. last_ok_at advances and ONE
 *                   kind='retrieval' usage row lands (ref = retrieval_id).
 *   needs_selection the row is connected but no asset_ref is picked. S2 has
 *                   no asset enumeration (S3 adds it), so this is the
 *                   conservative rule: NEVER credentials without an asset —
 *                   an operator acting on the wrong Search Console property
 *                   is the bug this status exists to prevent.
 *   needs_reauth    the row already says so, or retrieval failed with an
 *                   error POSITIVELY identified as auth/expired/revoked
 *                   (AUTH_ERROR_NAMES below). Side-effect: the row flips, so
 *                   the S1 card surfaces Reconnect.
 *   disconnected    no row for the pair in THIS environment, or a
 *                   disconnected row.
 *   unavailable     EVERYTHING else — timeout, 429, 5xx, unrecognised
 *                   shapes. Persists nothing, meters nothing, surfaces no
 *                   reconnect; the raw error is logged (status + error name,
 *                   never values) for triage. needs_reauth is never the
 *                   default bucket: a Pipedream outage must not read as
 *                   fifteen customers needing to reconsent.
 *
 * Resolution matches the configured environment only (PIPEDREAM_ENV): a
 * production row is invisible to a development deployment and vice versa.
 */

/**
 * Every provider this resolver answers for — brokered and native alike. One
 * union rather than two functions, because the CALLER should not have to know
 * which custody a provider is on; that is the whole point of the switch below.
 */
export type VaultProvider = ConnectProvider | NativeProvider;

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

/**
 * The POSITIVE identifications — substring matches on the error name the
 * client threw (lowercased), STATUS-GATED: a name only counts on a status
 * that can actually mean auth (400/401/403). 429 and 5xx are NEVER
 * auth-class regardless of text — "upstream token cache expired" on a 503 is
 * an outage describing itself, not a revocation. An error matching nothing
 * is `unavailable`, by design. (The client retries a 401 once on a fresh
 * platform bearer before throwing, so a 401 reaching this classifier is the
 * account's own state, not our stale token.)
 *
 * The one non-error shape, handled apart from the list: `missing_credentials`
 * at HTTP 200 is the pre-BYO signature, recorded live 2026-08-12 (dev
 * project, demo_owner's google_search_console account) — an account minted
 * on Pipedream's built-in OAuth client answers include_credentials with 200
 * and the credentials field silently OMITTED, no error at all. The client
 * names that shape, and classifying it here IS the one-time transition: a
 * connected row minted before the BYO client attach degrades to
 * needs_reauth, and the owner reconnects through the existing S1 flow onto
 * the BYO client. No manual migration step. (reconcileChannels also flips
 * such rows eagerly when PIPEDREAM_BYO_ATTACHED_AT is set — this is the lazy
 * backstop.)
 */
const AUTH_ERROR_NAMES = [
  'invalid_grant',
  'invalid_token',
  'expired',
  'revoked',
  'reauth',
] as const;

function isAuthClassError(error: unknown): boolean {
  if (!(error instanceof PipedreamRetrievalError)) return false;
  const code = error.code.toLowerCase();
  if (error.status === 200) return code.includes('missing_credentials');
  if (error.status !== 400 && error.status !== 401 && error.status !== 403) return false;
  return AUTH_ERROR_NAMES.some((name) => code.includes(name));
}

/**
 * Fresh provider credentials for one workspace's channel — the server-only
 * handoff the operator runtime calls. See the module comment for the five
 * outcomes; the return is exactly one of them, never a throw for a Pipedream
 * failure (only infrastructure faults — our own DB down — escape).
 */
export async function vaultCredentials(
  workspaceId: string,
  provider: VaultProvider,
): Promise<VaultCredentialsResult> {
  const db = (await getDb()).rawDriver();
  const environment = pipedreamEnvironment();
  const rows = await listConnections(db, workspaceId, environment);
  const row = rows.find((r) => r.provider === provider);

  if (!row || row.status === 'disconnected') return { status: 'disconnected' };
  if (row.status === 'needs_reauth') return { status: 'needs_reauth' };

  // CVL-15 — THE CUSTODY SWITCH, and the whole of it. Everything above is
  // shared because it reads the row's own status, which means the same thing
  // whoever holds the credential; everything below is Pipedream's. The
  // RETURN TYPE does not change, so `proposal-adapter` and every operator
  // caller are untouched by a provider arriving on the other path.
  if (row.custody === 'native') {
    if (!isNativeProvider(provider)) {
      console.error('[connect-vault] native custody on a brokered provider', provider, workspaceId);
      return { status: 'unavailable' };
    }
    return nativeCredentials(db, workspaceId, provider, environment, row);
  }
  // Falsy, not just null: '' names nothing an operator could act on either.
  if (!row.asset_ref) return { status: 'needs_selection' };
  if (!row.pipedream_account_id) {
    // A connected row is always bound (bindConnection is the only writer of
    // connected) — an unbound one is corrupt state, filed under unavailable.
    console.error('[connect-vault] connected row without an account id', provider, workspaceId);
    return { status: 'unavailable' };
  }
  const accountId = row.pipedream_account_id;

  let credentials: Record<string, unknown>;
  try {
    credentials = await getPipedreamClient().getAccountCredentials(accountId);
  } catch (error) {
    if (isAuthClassError(error)) {
      // Account-bound: the flip lands only while the RESOLVED binding still
      // stands — a row rebound to a new account between resolution and here
      // (an interleaved reconnect) keeps its fresh truth.
      await markNeedsReauth(db, workspaceId, provider, environment, accountId);
      return { status: 'needs_reauth' };
    }
    // Status + error name only — PipedreamRetrievalError carries no values,
    // and nothing else in this path ever held one.
    console.error(
      '[connect-vault] retrieval unavailable',
      provider,
      error instanceof Error ? error.message : String(error),
    );
    return { status: 'unavailable' };
  }

  const retrievalId = randomUUID();
  await touchConnectionOk(db, workspaceId, provider, environment);
  await recordConnectionUsage(db, workspaceId, provider, 'retrieval', retrievalId);
  return { status: 'credentials', credentials, asset_ref: row.asset_ref, retrieval_id: retrievalId };
}

/**
 * The operator runtime's meter (CVL-86 calls this; operators never insert
 * into connection_usage directly). One kind='run' row per runRef, idempotent
 * by the table's unique index — a retried run never double-counts.
 *
 * runRef contract for the CVL-86 consumer: non-empty, at most 200
 * characters, charset-free — any string inside the bound is a valid ref, and
 * idempotency is exact string equality on it. Outside the bound this throws
 * and nothing lands.
 */
export async function recordRunUsage(
  workspaceId: string,
  provider: ConnectProvider,
  runRef: string,
): Promise<void> {
  if (!runRef) throw new Error('recordRunUsage: runRef is required');
  if (runRef.length > 200) throw new Error('recordRunUsage: runRef exceeds 200 characters');
  const db = (await getDb()).rawDriver();
  await recordConnectionUsage(db, workspaceId, provider, 'run', runRef);
}
