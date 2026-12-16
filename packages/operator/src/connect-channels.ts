import {
  bindConnection,
  disconnectConnection,
  listConnections,
  markNeedsReauth,
  setConnectionAsset,
  setPendingDeletes,
  splitPendingDeletes,
  type ConnectionRow,
  type ConnectionStatus,
  type PgDriver,
} from '@convertlyft/db';
import { enumerateAssets } from './connect-assets';
import { NATIVE_PROVIDERS, type NativeProvider } from './connect-native';
import { vendorUrl } from './vendor-endpoints';
import {
  getPipedreamClient,
  isPipedreamConfigured,
  pipedreamEnvironment,
  type PipedreamAccount,
} from './pipedream';

/**
 * Connect S1 (CVL-123) — the channel catalog and the reconciliation pass.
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
 * never read as fifteen customers disconnecting.
 */

/** The provider catalog this slice serves. Meta channels join later, gated —
 *  the PRD's catalog, not a guess. Slugs are Pipedream app name_slugs. */
export const CONNECT_PROVIDERS = [
  'google_search_console',
  'google_ads',
  'google_analytics',
  'google_my_business',
  'gitlab',
] as const;

export type ConnectProvider = (typeof CONNECT_PROVIDERS)[number];

/**
 * CVL-17 — providers whose connect lane needs an OWNER action that has not
 * happened, so the card must offer nothing to press.
 *
 * GitLab rides Pipedream like the Google four, but with a BYO OAuth client
 * the owner registers on their own GitLab and attaches to the Pipedream
 * project (owner decision 2026-08-13; `api` scope, because `write_repository`
 * is git-only and cannot open a merge request). Until that exists, a Connect
 * button would mint a link that dead-ends on Pipedream's side.
 *
 * It stays IN `CONNECT_PROVIDERS` regardless: reconciliation, the vault, the
 * asset picker and the push route are all built and all correct, so attaching
 * the client is one entry leaving this set — not a code path to write later.
 */
export const GATED_PROVIDERS: ReadonlySet<string> = new Set<string>(['gitlab']);

export function isConnectProvider(value: unknown): value is ConnectProvider {
  return typeof value === 'string' && (CONNECT_PROVIDERS as readonly string[]).includes(value);
}

/**
 * CVL-127 (PRD contract): the catalog the GET always answers IN FULL — gated
 * providers appear with their availability, never omitted. Meta is present
 * and gated not_available_yet until its lane lands (CVL-126); it is NOT a
 * ConnectProvider, so every write route refuses it by construction and the
 * reconciliation loop never asks Pipedream about it. pilot_pending exists in
 * the contract for dev-phase allowlist gating; under the owner transport
 * amendment (Pipedream's verified built-in client) nothing emits it today.
 */
export type ChannelAvailability = 'available' | 'not_available_yet' | 'pilot_pending';

export const CHANNEL_CATALOG: ReadonlyArray<{
  provider: ConnectProvider | NativeProvider | 'meta';
  availability: ChannelAvailability;
}> = [
  ...CONNECT_PROVIDERS.map((provider) => ({
    provider,
    // CVL-17: availability says whether a card has a lane a person can press
    // TODAY. A gated provider is fully built and still not pressable.
    availability: (GATED_PROVIDERS.has(provider) ? 'not_available_yet' : 'available') as ChannelAvailability,
  })),
  // CVL-15: available, and reached through native custody rather than
  // Pipedream. `availability` says whether a card has a connect lane; it never
  // said WHICH lane, and it does not start now.
  ...NATIVE_PROVIDERS.map((provider) => ({ provider, availability: 'available' as const })),
  { provider: 'meta', availability: 'not_available_yet' },
];

/** One card's worth of channel state — the GET /api/connect/channels row. */
export interface ChannelState {
  provider: ConnectProvider | NativeProvider | 'meta';
  availability: ChannelAvailability;
  status: ConnectionStatus | null;
  environment: 'development' | 'production';
  asset_ref: string | null;
  asset_label: string | null;
  /** 'selection' = connected but no asset picked yet (CVL-125): the card
   *  shows the "choose which one belongs to this site" step. */
  pending: 'selection' | null;
  revoke_incomplete: boolean;
  /**
   * Pipedream dev-environment constraints apply (external users capped, weekly
   * credential expiry) — true until the production app ships.
   *
   * CVL-15 made this a real boolean rather than the literal `true`. A native
   * row has no Pipedream account and no weekly expiry, and the card renders
   * this field as a sentence an owner reads: leaving it hardcoded would have
   * told GitHub users their access expires every week, which is a fabricated
   * claim about their integration.
   */
  dev_constraints: boolean;
  last_ok_at: string | null;
  /**
   * CVL-292 — WHY a card is not pressable, so the card can say it in words
   * instead of guessing. `gated` is the provider's own state (GitLab, Meta);
   * `broker_unconfigured` is this deployment's, and it is the one that was
   * telling owners to retry a 502 that could never succeed.
   *
   * Null when `availability` is 'available'. Never a sentence — the copy is
   * the surface's, and a reason travelling as prose is a claim this module has
   * no business making.
   */
  unavailable_reason: 'gated' | 'broker_unconfigured' | null;
}

/**
 * At most one Pipedream accounts-list per workspace per 5s. The channels
 * card's return-poll steps every 4s (POLL_STEP_MS), so this window means
 * roughly one list per poll step per workspace — acceptable traffic, and the
 * poll is never starved into timing out against a debounce that outlives it.
 * The stamp is earned only by a SUCCESSFUL list (a failure consumes nothing).
 * In-memory and per-instance — good for v1 where the app runs as a single
 * Vercel region's lambdas; a second instance would at worst double the calls,
 * never corrupt state, because reconciliation is idempotent. GlobalThis-
 * pinned like lib/rate-limit's map, and for the same module-registry reason.
 */
const DEBOUNCE_MS = 5_000;
const DEBOUNCE_KEY = '__convertlyftConnectDebounce__';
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

/**
 * CVL-124 (PRD-pinned): the moment our BYO OAuth client was attached to the
 * Pipedream project, as an ISO timestamp in PIPEDREAM_BYO_ATTACHED_AT.
 * Accounts minted BEFORE it live on Pipedream's built-in client and can
 * never serve credentials (include_credentials answers 200 with the field
 * omitted), so reconciliation flips such rows eagerly instead of every one
 * waiting for a vault call to find out. Absent or unparseable = not yet
 * attached: the vault's lazy missing_credentials path stands alone.
 */
function byoAttachedAtMs(): number | null {
  const raw = process.env.PIPEDREAM_BYO_ATTACHED_AT;
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : ms;
}

/** Deletes every account in `ids`, returning the ones still not confirmed
 *  gone. Failures are collected, never thrown — a park, not a crash. */
async function deleteAccounts(ids: Iterable<string>): Promise<string[]> {
  const client = getPipedreamClient();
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
 *   - when PIPEDREAM_BYO_ATTACHED_AT is set, a connected row whose
 *     connected_at predates it flips to needs_reauth FIRST, and its bound
 *     account is never a bind candidate again — a pre-BYO account can never
 *     serve credentials, so re-binding it would undo the flip on the same
 *     pass. The repair is the owner reconnecting: the new consent mints on
 *     the BYO client and binds here as a NEW account;
 *   - a healthy, non-parked account binds (newest first — the client contract
 *     orders the list); every OTHER account for the provider is deleted, so
 *     the ≤1-account invariant holds;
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
): Promise<{ stale: boolean }> {
  const map = debounceMap();
  const last = map.get(workspaceId);
  if (last !== undefined && Date.now() - last < DEBOUNCE_MS) {
    return { stale: false }; // rows as stored — recently reconciled
  }

  let accounts: PipedreamAccount[];
  try {
    accounts = await getPipedreamClient().listAccounts(workspaceId);
  } catch {
    return { stale: true }; // ZERO transitions, and NO debounce consumed
  }
  // Stamped only now: a failed list must not starve the card's return-poll
  // for a whole window while Pipedream recovers.
  map.set(workspaceId, Date.now());

  const environment = pipedreamEnvironment();
  const byoAttachedAt = byoAttachedAtMs();
  const rows = await listConnections(db, workspaceId, environment);

  for (const provider of CONNECT_PROVIDERS) {
    // CVL-15: `custody === 'pipedream'` is stated, not left to the fact that
    // no native provider is in CONNECT_PROVIDERS today. Reconciliation's whole
    // job is to make a row match what Pipedream says, and a native row is not
    // something Pipedream has an opinion about — the day one provider moves
    // custody, this loop must skip its row rather than mark it needs_reauth
    // for being absent from an accounts list it was never in.
    const row = rows.find((r) => r.provider === provider && r.custody === 'pipedream');
    const matching = accounts.filter((a) => a.app_slug === provider);
    const parked = splitPendingDeletes(row?.pending_delete_account_id);
    const toDelete = new Set(parked);

    // The pre-BYO guard: a binding older than the BYO client attach is bound
    // to an account that can never serve credentials. Flip BEFORE the
    // binding logic (once — only a connected row flips, account-bound so a
    // concurrent rebind wins), and keep excluding that account from binding
    // on every later pass, or the flip would be undone the moment the still-
    // healthy account is seen again.
    const preByoAccountId =
      byoAttachedAt !== null &&
      row !== undefined &&
      row.connected_at !== null &&
      Date.parse(row.connected_at) < byoAttachedAt
        ? row.pipedream_account_id
        : null;
    if (preByoAccountId && row!.status === 'connected') {
      await markNeedsReauth(db, workspaceId, provider, environment, preByoAccountId);
    }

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
      const bindable = matching.filter(
        (a) => a.healthy && !toDelete.has(a.id) && a.id !== preByoAccountId,
      );
      if (bindable.length > 0) {
        const bound = bindable[0]!;
        for (const account of matching) {
          if (account.id !== bound.id) toDelete.add(account.id);
        }
        await bindConnection(db, workspaceId, provider, environment, bound.id);
        // S3 (CVL-125): enumeration runs HERE, at the reconciliation that
        // flips (or holds) the row connected — exactly one asset
        // auto-selects; several leave the row awaiting the owner's pick.
        // Mirrors bindConnection's keep-rule: a rebind onto a NEW account
        // cleared the choice, so keptAsset is null and we enumerate again.
        const keptAsset =
          row !== undefined && row.pipedream_account_id === bound.id ? row.asset_ref : null;
        if (!keptAsset) {
          try {
            const assets = await enumerateAssets(workspaceId, provider, bound.id);
            if (assets.length === 1) {
              await setConnectionAsset(
                db,
                workspaceId,
                provider,
                environment,
                assets[0]!.id,
                assets[0]!.label,
                bound.id,
              );
            }
          } catch {
            // Best-effort by design: a quota refusal (GBP before Google's
            // data grant) or an outage leaves the row CONNECTED with no
            // selection — the card's picker retries; status never flips here.
          }
        }
      } else if (row?.status === 'connected' && row.pipedream_account_id) {
        const boundAccount = matching.find((a) => a.id === row.pipedream_account_id);
        if (boundAccount && !boundAccount.healthy) {
          await markNeedsReauth(db, workspaceId, provider, environment);
        }
      }
    }

    if (toDelete.size > 0) {
      const failed = await deleteAccounts(toDelete);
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
/**
 * CVL-15 — the owner takes a native channel back.
 *
 * WE CANNOT UNINSTALL THE APP FOR THEM, AND WE DO NOT PRETEND TO. A GitHub App
 * installation lives in the customer's own GitHub account; removing it is
 * their action on their settings page, and an API call that tried would be us
 * reaching further into their account than the consent they gave. So this
 * flips OUR row and hands back the address where they finish the job.
 *
 * There is nothing to park and nothing to retry — the difference from
 * `revokeChannel`, whose `revoke_incomplete` exists because a Pipedream delete
 * can fail halfway. Nothing here can be half-done.
 *
 * THE SNIPPET STAYS INSTALLED. It is a line in their repository, merged by a
 * person; we never had the power to take it out and disconnecting does not
 * change that. The card says so in words rather than leaving them to discover
 * their site is still sending us data.
 */
export async function revokeNativeChannel(
  db: PgDriver,
  workspaceId: string,
  provider: NativeProvider,
): Promise<{ revoke_incomplete: false; removal_url: string }> {
  await disconnectConnection(db, workspaceId, provider, pipedreamEnvironment());
  return { revoke_incomplete: false, removal_url: vendorUrl('github_web', '/settings/installations') };
}

export async function revokeChannel(
  db: PgDriver,
  workspaceId: string,
  provider: ConnectProvider,
): Promise<{ revoke_incomplete: boolean }> {
  const environment = pipedreamEnvironment();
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
    const accounts = await getPipedreamClient().listAccounts(workspaceId);
    ids = accounts.filter((a) => a.app_slug === provider).map((a) => a.id);
  } catch {
    const parkIds = [...new Set(knownId ? [...parked, knownId] : parked)];
    await setPendingDeletes(db, workspaceId, provider, environment, parkIds, true);
    return { revoke_incomplete: true };
  }

  const failed = await deleteAccounts(new Set([...parked, ...ids]));
  // Re-issue the disconnect (idempotent): a reconciliation interleaved
  // between the flip above and the deletes could have re-bound an account it
  // saw alive; with the accounts now gone, this closes that window.
  await disconnectConnection(db, workspaceId, provider, environment);
  await setPendingDeletes(db, workspaceId, provider, environment, failed, failed.length > 0);
  return { revoke_incomplete: failed.length > 0 };
}

/** The full catalog in the GET contract's shape — every provider appears,
 *  connected or not, so the card list never depends on what exists. */
export async function channelsPayload(
  db: PgDriver,
  workspaceId: string,
): Promise<ChannelState[]> {
  const environment = pipedreamEnvironment();
  const rows = await listConnections(db, workspaceId, environment);
  // CVL-292: whether this deployment has a broker at all. Read once per
  // payload, from the environment, so setting the three variables flips every
  // card on the next request with nothing to invalidate.
  const brokered = isPipedreamConfigured();
  return CHANNEL_CATALOG.map(({ provider, availability: catalogued }) => {
    // A gated provider has no connect lane, so no row can exist for it — and
    // even a stray one is never surfaced as state a card could act on.
    const row: ConnectionRow | undefined =
      catalogued === 'available' ? rows.find((r) => r.provider === provider) : undefined;
    /**
     * CVL-292 — `availability` has always meant "has a lane a person can press
     * TODAY" (see CHANNEL_CATALOG). A brokered provider on a deployment with
     * no Pipedream credentials has no such lane: `POST /connect/{p}/link`
     * answers 502 mint_failed on every press, for ever. Production said
     * `available` to five of them, and the card offered a button.
     *
     * Only an UNCONNECTED row flips. An existing connection is real state the
     * owner needs to see and act on — hiding it behind "not available yet"
     * would take away the disconnect control and assert something false about
     * what we hold. `needs_reauth` still offers Reconnect and that press can
     * still 502; what it no longer does is tell them to try again, because the
     * card reads the refusal (channel-cards.tsx).
     */
    const brokerBlocked =
      catalogued === 'available' && !row && !NATIVE_PROVIDERS.includes(provider as NativeProvider) && !brokered;
    const availability: ChannelAvailability = brokerBlocked ? 'not_available_yet' : catalogued;
    return {
      provider,
      availability,
      unavailable_reason: brokerBlocked
        ? ('broker_unconfigured' as const)
        : availability === 'available'
          ? null
          : ('gated' as const),
      status: row?.status ?? null,
      environment: row?.environment ?? environment,
      asset_ref: row?.asset_ref ?? null,
      asset_label: row?.asset_label ?? null,
      pending: row?.status === 'connected' && !row.asset_ref ? 'selection' : null,
      revoke_incomplete: Boolean(row?.pending_delete_account_id && row?.revoke_requested_at),
      dev_constraints: row?.custody !== 'native',
      last_ok_at: row?.last_ok_at ?? null,
    };
  });
}
