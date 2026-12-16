import { getDb, hasConnectionUsage, listConnections } from '@convertlyft/db';
import { getPipedreamClient, pipedreamEnvironment, pipedreamProxyTransport } from './pipedream';
import { directTransport, type GoogleApiRequest, type GoogleTransport } from './google-transport';
import { recordRunUsage } from './connect-vault';
import { vaultCredentials, type VaultCredentialsResult } from './connect-vault';
import type { ConnectProvider } from './connect-channels';
import { listProviderAssets } from './connect-assets';
import type { GscWindow, PathSearchJoin } from './gsc-client';
import type { Ga4Window } from './ga4-client';

/**
 * SEO S3 (CVL-91) + S6 (CVL-94), epic CVL-85 — the connector adapter: FIVE
 * operations, vendor-neutral, so a Pipedream exit swaps only the token source
 * underneath them. The adapter never BUILDS a vendor request — the thin
 * GSC/GA4/Ads clients own every request shape; the adapter resolves auth,
 * hands the clients a transport, and (mutate only) sends a caller-built op
 * through the resolved transport with the envelope and ledger around it.
 *
 *   getToken         status + a way to reach Google. PRIMARY transport is the
 *                    Pipedream Connect Proxy (Pipedream injects tenant creds
 *                    server-side — no BYO client, no include_credentials, works
 *                    live today). The DIRECT/include_credentials path stays as a
 *                    documented fallback behind the same seam (transport:'direct')
 *                    for a future Pipedream exit.
 *   refreshExpiry    surface expiry + who owns the refresh. It refreshes NOTHING
 *                    itself (see the seam note on refreshExpiry).
 *   listProperties   GSC sites / GA4 properties / Ads customers / GBP
 *                    locations, read-only (delegates the vendor calls to the
 *                    thin clients via lib/connect-assets, CVL-125).
 *   handoffConsentUI the connect link a person consents at — reuses CVL-123's
 *                    mint.
 *   mutate           CVL-94: the adapter's ONE write path — every vendor
 *                    mutation (CVL-119 apply/revert) rides it; pinned error
 *                    envelope, idempotent by the connection_usage run ledger.
 *
 * ADS TRANSPORTS (owner decision 2026-08-12): proxy = demo/pilot lane
 * (Pipedream injects OAuth; NO developer token — measured); direct + the
 * owner's dev token (GOOGLE_ADS_DEVELOPER_TOKEN, adapter config) = the
 * at-scale lane. Both satisfy the same seam; the Ads client attaches the
 * token per-request and either transport carries it.
 *
 * BING: not in Pipedream (verified) — OPTIONAL / deferred, no client built. If
 * built later, use OAuth2, NOT the Bing Webmaster API key (the key is unscoped
 * and write-capable).
 */

export type AdapterTransport = 'proxy' | 'direct';

/** The typed result of getToken — the vault's five outcomes, made
 *  vendor-neutral. `token` is the success member (renamed from the vault's
 *  `credentials`, because the proxy path never hands us a credential). */
export type AdapterToken =
  | {
      status: 'token';
      transport: 'proxy';
      /** Pipedream account id the proxy injects credentials for. */
      accountId: string;
      assetRef: string;
      /** Always null on the proxy path: Pipedream holds the token, not us. */
      expiresAt: null;
    }
  | {
      status: 'token';
      transport: 'direct';
      accessToken: string;
      assetRef: string;
      expiresAt: string | null;
      retrievalId: string;
    }
  | { status: 'needs_reauth' }
  | { status: 'needs_selection' }
  | { status: 'disconnected' }
  | { status: 'unavailable' };

/**
 * The pure mapper the DIRECT/fallback transport uses: vault union → adapter
 * result. Not a fifth operation — it is the body of getToken's direct branch,
 * exported so the mapping (every union member, one-to-one) is unit-testable
 * without a live vault. A `credentials` shape missing the access token is
 * `unavailable`, never a broken token handed downstream.
 */
export function mapVaultToAdapter(v: VaultCredentialsResult): AdapterToken {
  switch (v.status) {
    case 'needs_reauth':
      return { status: 'needs_reauth' };
    case 'needs_selection':
      return { status: 'needs_selection' };
    case 'disconnected':
      return { status: 'disconnected' };
    case 'unavailable':
      return { status: 'unavailable' };
    case 'credentials': {
      const accessToken = v.credentials['oauth_access_token'];
      if (typeof accessToken !== 'string' || !accessToken) return { status: 'unavailable' };
      const exp = v.credentials['expires_at'];
      const expiresAt =
        typeof exp === 'string'
          ? exp
          : typeof exp === 'number'
            ? // Google OAuth expiry is epoch SECONDS, but a provider that already
              // hands milliseconds must not be multiplied again into a nonsense
              // year: a value past the ms threshold (1e12 ≈ year 2001 in ms) is
              // already milliseconds.
              new Date(exp > 1e12 ? exp : exp * 1000).toISOString()
            : null;
      return {
        status: 'token',
        transport: 'direct',
        accessToken,
        assetRef: v.asset_ref,
        expiresAt,
        retrievalId: v.retrieval_id,
      };
    }
  }
}

/**
 * Resolve the PROXY target from the connection row ALONE — no include_credentials
 * call, so the built-in OAuth client's "credentials absent" needs_reauth (the
 * CVL-124 blocker) does not apply to the proxy read path. Mirrors the vault's
 * early returns, minus the credential fetch.
 */
async function resolveProxyTarget(
  workspaceId: string,
  provider: ConnectProvider,
): Promise<AdapterToken> {
  const db = (await getDb()).rawDriver();
  const environment = pipedreamEnvironment();
  const rows = await listConnections(db, workspaceId, environment);
  const row = rows.find((r) => r.provider === provider);
  if (!row || row.status === 'disconnected') return { status: 'disconnected' };
  if (row.status === 'needs_reauth') return { status: 'needs_reauth' };
  if (!row.asset_ref) return { status: 'needs_selection' };
  if (!row.pipedream_account_id) return { status: 'unavailable' }; // corrupt: connected but unbound
  return {
    status: 'token',
    transport: 'proxy',
    accountId: row.pipedream_account_id,
    assetRef: row.asset_ref,
    expiresAt: null,
  };
}

// ── Operation 1: getToken ───────────────────────────────────────────────────

export async function getToken(
  workspaceId: string,
  provider: ConnectProvider,
  opts?: { transport?: AdapterTransport },
): Promise<AdapterToken> {
  if (opts?.transport === 'direct') {
    return mapVaultToAdapter(await vaultCredentials(workspaceId, provider));
  }
  return resolveProxyTarget(workspaceId, provider);
}

// ── Operation 2: refreshExpiry ──────────────────────────────────────────────

export interface ExpiryStatus {
  provider: ConnectProvider;
  state: AdapterToken['status'];
  expiresAt: string | null;
  refreshOwner: 'pipedream_on_retrieval';
  expired: boolean;
}

/**
 * Surface expiry + who owns the refresh. It refreshes NOTHING itself.
 *
 * On the proxy transport there is no local token to expire — Pipedream holds it
 * and, per the still-open CVL-124 question, is ASSUMED to refresh it on each
 * retrieval (refresh_owner = pipedream_on_retrieval). That assumption is
 * UNVERIFIED until the BYO client lands and we can watch a refresh happen.
 *
 * TODO(CVL-124): if the BYO measurement shows Pipedream does NOT refresh on
 * retrieval, wire providerRefresh() (the documented seam below) into this path —
 * a POST to the provider's OAuth token endpoint with the stored refresh token.
 * Until answered, that seam stays unused and this only reports state.
 */
export async function refreshExpiry(
  workspaceId: string,
  provider: ConnectProvider,
  opts?: { transport?: AdapterTransport },
): Promise<ExpiryStatus> {
  // Thread the active transport through: without it getToken always took the
  // proxy path, the direct branch below was unreachable, and `expired` was a
  // hardcoded false — a silent no-op on a direct-path expiry check.
  const tok = await getToken(workspaceId, provider, opts);
  // Non-null only on the direct fallback transport, which carries expires_at;
  // the proxy transport never holds the token, so nothing local expires.
  const expiresAt = tok.status === 'token' && tok.transport === 'direct' ? tok.expiresAt : null;
  return {
    provider,
    state: tok.status,
    expiresAt,
    refreshOwner: 'pipedream_on_retrieval',
    // Computed against the clock on the direct path; stays false on the proxy
    // path, where expiresAt is null because Pipedream holds the token.
    expired: expiresAt !== null && Date.parse(expiresAt) <= Date.now(),
  };
}

// ── Operation 3: listProperties ─────────────────────────────────────────────

export type PropertyList =
  | { status: 'ok'; properties: Array<{ id: string; label: string }> }
  | { status: 'needs_reauth' | 'needs_selection' | 'disconnected' | 'unavailable' };

/**
 * The tenant's readable assets (GSC sites / GA4 properties / Ads customers /
 * GBP locations). Read-only. The vendor calls live in the thin clients behind
 * lib/connect-assets' one dispatch (CVL-125); the adapter only resolves auth
 * and hands the dispatch a transport bound to (workspace, account).
 */
export async function listProperties(
  workspaceId: string,
  provider: ConnectProvider,
  opts?: { transport?: AdapterTransport },
): Promise<PropertyList> {
  const tok = await getToken(workspaceId, provider, opts);
  if (tok.status !== 'token') return { status: tok.status };
  // Both transports resolve here: the proxy primary, and the direct fallback a
  // Pipedream exit swaps in (previously this hardcoded proxy-only and returned
  // unavailable on the direct path).
  const transport =
    tok.transport === 'direct'
      ? directTransport(tok.accessToken)
      : pipedreamProxyTransport(workspaceId, tok.accountId);
  return { status: 'ok', properties: await listProviderAssets(provider, transport) };
}

// ── Operation 4: handoffConsentUI ───────────────────────────────────────────

/** The connect link a person consents at — reuses CVL-123's mint. The app slug
 *  is pinned so the Connect page lands on the right provider, not an app picker
 *  (same as POST /api/connect/[provider]/link). */
export async function handoffConsentUI(
  workspaceId: string,
  provider: ConnectProvider,
): Promise<{ connect_link_url: string; expires_at: string }> {
  const minted = await getPipedreamClient().mintConnectToken(workspaceId);
  const url = new URL(minted.connect_link_url);
  url.searchParams.set('app', provider);
  return { connect_link_url: url.toString(), expires_at: minted.expires_at };
}

// ── Operation 5: mutate (CVL-94) — the adapter's ONE write path ─────────────

export type MutateFailureCode =
  | 'timeout'
  | 'rate_limited'
  | 'auth_revoked'
  | 'contract_drift'
  | 'vendor_error';

export type MutateResult<T = unknown> =
  | { ok: true; result: T | null; deduplicated: boolean }
  | { ok: false; code: MutateFailureCode; retryable: boolean };

const MUTATE_TIMEOUT_MS = 60_000;
const MUTATE_MAX_RETRIES = 2;

/** HTTP-status classification for the pinned envelope. Transports throw
 *  Errors whose message carries the upstream status plus the vendor error
 *  NAME as a bare token (never a message or value) — UNSUPPORTED_VERSION is
 *  how a sunset API version announces itself, and it must land as
 *  contract_drift, not a generic vendor_error. */
function classifyMutateError(error: unknown): { code: MutateFailureCode; retryable: boolean } {
  const message = error instanceof Error ? error.message : String(error);
  if (/\b429\b/.test(message)) return { code: 'rate_limited', retryable: true };
  if (/\b40[13]\b/.test(message)) return { code: 'auth_revoked', retryable: false };
  if (/UNSUPPORTED_VERSION|contract/i.test(message)) {
    return { code: 'contract_drift', retryable: false };
  }
  if (/\b5\d\d\b/.test(message)) return { code: 'vendor_error', retryable: true };
  return { code: 'vendor_error', retryable: false };
}

/**
 * Every vendor WRITE goes exclusively through here (CVL-119's apply/revert);
 * reads stay on the read ops, enforced by shape: a :search/:searchStream op
 * throws before any resolution. The envelope is pinned (panel v2): 60s
 * timeout, at most 2 retries and only on retryable outcomes, idempotency by
 * the connection_usage run ledger — a duplicate key answers deduplicated
 * and NEVER re-fires the vendor call. The key is consumed only by a
 * SUCCESSFUL send, so a failed apply stays retryable under the same key.
 *
 * ponytail: the dedup check-then-send has a concurrent-caller window —
 * CVL-119's approval queue serializes applies; add a DB lock if a second
 * concurrent driver ever exists.
 */
export async function mutate<T = unknown>(
  workspaceId: string,
  provider: ConnectProvider,
  op: GoogleApiRequest,
  idempotencyKey: string,
  opts?: { transport?: AdapterTransport; timeoutMs?: number; backoffMs?: number },
): Promise<MutateResult<T>> {
  // 'mutate:' namespaces apply keys apart from CVL-86's operator-run refs in
  // the shared (workspace, provider, kind='run') ledger — a metering runRef
  // must never dedupe-skip a write, nor an apply key inflate the run meter.
  const ledgerRef = `mutate:${idempotencyKey}`;
  if (!idempotencyKey || ledgerRef.length > 200) {
    throw new Error('mutate: idempotencyKey is required (≤193 chars)');
  }
  // Allowlist by shape: only Google's `:mutate` verbs pass. Every read POST
  // in this codebase (googleAds:search, GA4 :runReport, GSC
  // searchanalytics/query) fails this, by construction rather than by list.
  // ponytail: a future non-":mutate" write verb (e.g. an upload) widens this
  // deliberately, with its own test.
  if (op.method !== 'POST' || !/:mutate$/.test(new URL(op.url).pathname)) {
    throw new Error('mutate refuses read-shaped ops — only :mutate verbs pass');
  }

  const db = (await getDb()).rawDriver();
  if (await hasConnectionUsage(db, workspaceId, provider, 'run', ledgerRef)) {
    return { ok: true, result: null, deduplicated: true };
  }

  const tok = await getToken(workspaceId, provider, opts);
  if (tok.status !== 'token') {
    if (tok.status === 'needs_reauth' || tok.status === 'disconnected') {
      return { ok: false, code: 'auth_revoked', retryable: false };
    }
    // needs_selection is a caller/config gap (not retryable as-is);
    // unavailable is the vault's transient bucket (retry later).
    return { ok: false, code: 'vendor_error', retryable: tok.status === 'unavailable' };
  }
  const transport: GoogleTransport =
    tok.transport === 'direct'
      ? directTransport(tok.accessToken)
      : pipedreamProxyTransport(workspaceId, tok.accountId);

  const timeoutMs = opts?.timeoutMs ?? MUTATE_TIMEOUT_MS;
  const backoffMs = opts?.backoffMs ?? 250;
  let failure: { code: MutateFailureCode; retryable: boolean } = {
    code: 'vendor_error',
    retryable: false,
  };
  let sent: { value: T } | null = null;
  for (let attempt = 0; attempt <= MUTATE_MAX_RETRIES; attempt += 1) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, backoffMs * attempt));
    const TIMEOUT = Symbol('timeout');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // ponytail: race-based timeout — the underlying fetch keeps running in
      // the background after we give up; an AbortSignal through the
      // transports when a hung vendor call ever holds real resources.
      const outcome = await Promise.race([
        transport.send<T>(op),
        new Promise<typeof TIMEOUT>((r) => {
          timer = setTimeout(() => r(TIMEOUT), timeoutMs);
        }),
      ]);
      if (outcome === TIMEOUT) {
        failure = { code: 'timeout', retryable: true };
        continue;
      }
      sent = { value: outcome as T };
      break;
    } catch (error) {
      failure = classifyMutateError(error);
      if (!failure.retryable) break;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  if (!sent) return { ok: false, ...failure };

  // The ledger write sits OUTSIDE the classified loop: the vendor call
  // SUCCEEDED, so nothing may re-enter the retry path, and a ledger failure
  // must not read as a failed apply (the sanctioned caller retry would
  // double-fire the mutation). Worst case here is an unconsumed key — a
  // duplicate send guarded by the vendor's own idempotence — never a
  // false failure.
  try {
    await recordRunUsage(workspaceId, provider, ledgerRef);
  } catch (error) {
    console.error(
      '[seo-connectors] mutate ledger write failed after a successful send',
      provider,
      error instanceof Error ? error.message : String(error),
    );
  }
  return { ok: true, result: sent.value, deduplicated: false };
}

// Re-exported for the read path a later slice wires end-to-end (adapter token →
// proxy transport → gscQueryByPage → reconcileGscPages → joinGscToPaths).
export type { GscWindow, Ga4Window, PathSearchJoin };
