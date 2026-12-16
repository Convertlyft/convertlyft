import {
  bindConnection,
  disconnectConnection,
  listConnections,
  markNeedsReauth,
  setConnectionAsset,
  setConnectionAssetPermission,
  connectionAssetPermission,
  setPendingDeletes,
  splitPendingDeletes,
  type ConnectEnvironment,
  type PgDriver,
} from './connections-store.ts';
import type { AssetEnumerator } from './connect-assets.ts';
import type { PipedreamAccount, PipedreamClient } from './pipedream.ts';
import type { ProxyUpstream } from './google-transport.ts';

/**
 * The brokered channel catalog and the reconciliation pass — ported from the
 * old app's `lib/connect-channels.ts`, trimmed to the two Google providers
 * this service serves, with dependencies INJECTED (the old module read
 * globalThis seams; this service passes the client and the enumerator in).
 *
 * THE ROW MIRRORS PIPEDREAM. Nothing here trusts a browser's word that a
 * consent completed: a channel becomes connected only when Pipedream's own
 * accounts list shows a healthy account for it, and the SAME pass is where
 * duplicates are collapsed and parked deletes are retried. One reader, one
 * writer, one invariant: at most one Pipedream account per (workspace,
 * provider).
 *
 * The failure guard is absolute: if the accounts list cannot be read, ZERO
 * rows transition and the caller reports stale — a Pipedream outage must
 * never read as customers disconnecting.
 *
 * THE PRE-BYO GUARD IS DELIBERATELY NOT PORTED. The old module flipped rows
 * whose account predated the BYO OAuth client because only BYO accounts could
 * serve include_credentials. This service never calls include_credentials —
 * the proxy transport is the read path and works on Pipedream's built-in
 * client — so the distinction does not exist here.
 */

/** The providers this service brokers, as OUR rows name them. The route
 *  parameter, the connections.provider value and the card key are the one
 *  string; only the Pipedream app slug differs (see pipedreamSlug).
 *
 *  S14: `github` joined for everyone new (MVP-LAUNCH D14). It is the one
 *  provider that ALSO has a native custody — the owner's private GitHub App —
 *  and the two share a row key, so every place below that could touch a github
 *  row says which custody it means. */
export const BROKERED_PROVIDERS = ['google_search_console', 'google_business_profile', 'github'] as const;

export type BrokeredProvider = (typeof BROKERED_PROVIDERS)[number];

export function isBrokeredProvider(value: unknown): value is BrokeredProvider {
  return typeof value === 'string' && (BROKERED_PROVIDERS as readonly string[]).includes(value);
}

/** The vendor-owned Pipedream app name_slug per provider. GBP is the one
 *  rename: our row says google_business_profile, Pipedream's catalog says
 *  google_my_business — the mapping lives HERE and nowhere else. */
export function pipedreamSlug(provider: BrokeredProvider): string {
  return provider === 'google_business_profile' ? 'google_my_business' : provider;
}

/** Which vendor's hosts this provider's proxy calls may reach — the lane the
 *  transport's host guard holds them to (google-transport `ProxyUpstream`). */
export function proxyUpstream(provider: BrokeredProvider): ProxyUpstream {
  return provider === 'github' ? 'github' : 'google';
}

export interface ReconcileDeps {
  client: PipedreamClient;
  enumerate: AssetEnumerator;
}

/**
 * At most one Pipedream accounts-list per workspace per 5s — the channels
 * page's return-poll steps every few seconds, and reconciliation is
 * idempotent, so a stamp earned by a SUCCESSFUL list only (a failure consumes
 * nothing) bounds the traffic without starving the poll. In-memory and
 * per-instance; a second instance would at worst double the calls, never
 * corrupt state.
 */
const DEBOUNCE_MS = 5_000;
const DEBOUNCE_KEY = '__cvlConnectDebounce__';
const g = globalThis as Record<string, unknown>;

function debounceMap(): Map<string, number> {
  let map = g[DEBOUNCE_KEY] as Map<string, number> | undefined;
  if (!map) {
    map = new Map();
    g[DEBOUNCE_KEY] = map;
  }
  return map;
}

export function resetConnectDebounceForTesting(): void {
  debounceMap().clear();
}

/** Deletes every account in `ids`, returning the ones still not confirmed
 *  gone. Failures are collected, never thrown — a park, not a crash. */
async function deleteAccounts(client: PipedreamClient, ids: Iterable<string>): Promise<string[]> {
  const failed: string[] = [];
  for (const id of ids) {
    let ok = false;
    try {
      ok = await client.deleteAccount(id);
    } catch {
      ok = false;
    }
    if (!ok) failed.push(id);
  }
  return failed;
}

/**
 * Reconcile ONE workspace's rows against Pipedream's account list.
 *
 * Per provider, in order:
 *   - a healthy, non-parked account binds (newest first — the client contract
 *     orders the list); every OTHER account for the provider is deleted, so
 *     the ≤1-account invariant holds. Exactly one asset auto-selects when the
 *     enumeration returns exactly one; several leave the row awaiting the
 *     owner's pick;
 *   - a connected row whose bound account went unhealthy degrades to
 *     needs_reauth;
 *   - a connected row whose account is MISSING from an otherwise-successful
 *     list keeps its state: absence on one read could be Pipedream lag, and
 *     the only hand that flips rows down is the owner's revoke;
 *   - a disconnected row with an UNRESOLVED revoke (revoke_requested_at set
 *     and newer than any connected_at) treats every matching account as
 *     residue to DELETE, never a candidate to bind — binding would resurrect
 *     a connection the owner explicitly ended. The stamp lifts on the next
 *     successful mint (the link route clears it) or when the parked deletes
 *     all confirm;
 *   - parked deletes are retried; confirmations clear the column. A parked
 *     account is never re-bound — the owner already said no to it.
 */
export async function reconcileChannels(
  db: PgDriver,
  workspaceId: string,
  environment: ConnectEnvironment,
  deps: ReconcileDeps,
): Promise<{ stale: boolean }> {
  const map = debounceMap();
  const last = map.get(workspaceId);
  if (last !== undefined && Date.now() - last < DEBOUNCE_MS) {
    return { stale: false }; // rows as stored — recently reconciled
  }

  let accounts: PipedreamAccount[];
  try {
    accounts = await deps.client.listAccounts(workspaceId);
  } catch {
    return { stale: true }; // ZERO transitions, and NO debounce consumed
  }
  // Stamped only now: a failed list must not starve the card's return-poll
  // for a whole window while Pipedream recovers.
  map.set(workspaceId, Date.now());

  const rows = await listConnections(db, workspaceId, environment);

  for (const provider of BROKERED_PROVIDERS) {
    // `custody === 'pipedream'` is stated, not assumed: reconciliation's whole
    // job is to make a row match what Pipedream says, and a native row is not
    // something Pipedream has an opinion about.
    const row = rows.find((r) => r.provider === provider && r.custody === 'pipedream');
    // S14. A LIVE NATIVE ROW IS NOT OURS TO REBIND. `bindConnection` upserts on
    // (workspace, provider, environment) and stamps custody 'pipedream', so
    // without this a stray Pipedream github account would silently take over
    // the owner's GitHub App installation. A disconnected native row is no
    // longer anybody's connection, and the new lane may have it.
    if (rows.some((r) => r.provider === provider && r.custody === 'native' && r.status !== 'disconnected')) {
      continue;
    }
    const slug = pipedreamSlug(provider);
    const matching = accounts.filter((a) => a.app_slug === slug);
    const parked = splitPendingDeletes(row?.pending_delete_account_id);
    const toDelete = new Set(parked);

    // An unresolved revoke: the owner ended this connection and its Pipedream
    // cleanup has not been confirmed. `>=` not `>` so a same-millisecond tie
    // resolves toward the revoke — the stamp only exists because the owner
    // acted last.
    const revokeUnresolved =
      row?.status === 'disconnected' &&
      row.revoke_requested_at !== null &&
      (row.connected_at === null || row.revoke_requested_at >= row.connected_at);

    if (revokeUnresolved) {
      for (const account of matching) toDelete.add(account.id);
    } else {
      const bindable = matching.filter((a) => a.healthy && !toDelete.has(a.id));
      if (bindable.length > 0) {
        const bound = bindable[0]!;
        for (const account of matching) {
          if (account.id !== bound.id) toDelete.add(account.id);
        }
        await bindConnection(db, workspaceId, provider, environment, bound.id);
        // Enumeration runs HERE, at the reconciliation that flips (or holds)
        // the row connected — exactly one asset auto-selects; several leave
        // the row awaiting the owner's pick. Mirrors bindConnection's keep-
        // rule: a rebind onto a NEW account cleared the choice.
        const keptAsset =
          row !== undefined && row.pipedream_account_id === bound.id ? row.asset_ref : null;
        if (!keptAsset) {
          try {
            // S14: never for github. One Search Console site is the only
            // thing the person could have meant; a repository is somewhere we
            // WRITE, and the person picks it themselves even when it is the
            // only one (PRD story 33). Skipped before the call, not after.
            const assets = provider === 'github' ? [] : await deps.enumerate(workspaceId, provider, bound.id);
            if (assets.length === 1) {
              const stored = await setConnectionAsset(
                db,
                workspaceId,
                provider,
                environment,
                assets[0]!.id,
                assets[0]!.label,
                bound.id,
              );
              // CVL-551: what the account may do on it (Search Console's permissionLevel): only a siteOwner is verified.
              if (stored) await setConnectionAssetPermission(db, workspaceId, provider, environment, assets[0]!.id, assets[0]!.permission ?? null);
            }
          } catch {
            // Best-effort by design: a quota refusal (GBP before Google's
            // data grant) or an outage leaves the row CONNECTED with no
            // selection — the card's picker retries; status never flips here.
          }
        } else if (provider === 'google_search_console' && (await connectionAssetPermission(db, workspaceId, provider, environment)) === null) {
          // CVL-551: a property picked before its permission was kept gets it read once, here. Best-effort: an outage
          // leaves it unknown (not verified) and the next reconciliation tries again.
          try {
            const kept = (await deps.enumerate(workspaceId, provider, bound.id)).find((a) => a.id === keptAsset);
            if (kept?.permission) await setConnectionAssetPermission(db, workspaceId, provider, environment, kept.id, kept.permission);
          } catch { /* unknown stays unknown */ }
        }
      } else if (row?.status === 'connected' && row.pipedream_account_id) {
        const boundAccount = matching.find((a) => a.id === row.pipedream_account_id);
        if (boundAccount && !boundAccount.healthy) {
          await markNeedsReauth(db, workspaceId, provider, environment);
        }
      }
    }

    if (toDelete.size > 0) {
      const failed = await deleteAccounts(deps.client, toDelete);
      await setPendingDeletes(db, workspaceId, provider, environment, failed);
    }
  }

  return { stale: false };
}

/**
 * The owner revoked a channel. The row flips FIRST and is authoritative;
 * then every Pipedream account for the pair is deleted. A delete that cannot
 * be confirmed — or an accounts-list that cannot be read at all — is parked
 * with `revoke_requested_at` stamped, surfaces as revoke_incomplete, and the
 * next reconciliation retries it (deleting, never binding, while the stamp
 * stands).
 */
export async function revokeChannel(
  db: PgDriver,
  workspaceId: string,
  provider: BrokeredProvider,
  environment: ConnectEnvironment,
  client: PipedreamClient,
): Promise<{ revoke_incomplete: boolean }> {
  const rows = await listConnections(db, workspaceId, environment);
  const row = rows.find((r) => r.provider === provider);
  const knownId = row?.pipedream_account_id ?? null;
  const parked = splitPendingDeletes(row?.pending_delete_account_id);

  await disconnectConnection(db, workspaceId, provider, environment);

  // ALL accounts for the pair, from Pipedream's own list. If the list cannot
  // be read, cleanup cannot be CONFIRMED complete for accounts we never saw:
  // park what the row knew, stamp the revoke, and answer incomplete — the
  // stamp keeps reconciliation deleting (never binding) whatever surfaces
  // for this pair until the owner mints again.
  let ids: string[];
  try {
    const slug = pipedreamSlug(provider);
    const accounts = await client.listAccounts(workspaceId);
    ids = accounts.filter((a) => a.app_slug === slug).map((a) => a.id);
  } catch {
    const parkIds = [...new Set(knownId ? [...parked, knownId] : parked)];
    await setPendingDeletes(db, workspaceId, provider, environment, parkIds, true);
    return { revoke_incomplete: true };
  }

  const failed = await deleteAccounts(client, new Set([...parked, ...ids]));
  // Re-issue the disconnect (idempotent): a reconciliation interleaved
  // between the flip above and the deletes could have re-bound an account it
  // saw alive; with the accounts now gone, this closes that window.
  await disconnectConnection(db, workspaceId, provider, environment);
  await setPendingDeletes(db, workspaceId, provider, environment, failed, failed.length > 0);
  return { revoke_incomplete: failed.length > 0 };
}
