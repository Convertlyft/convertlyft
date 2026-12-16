import http from 'node:http';
import {
  clearRevokeRequested,
  disconnectConnection,
  listConnections,
  setConnectionAsset,
  setConnectionAssetPermission,
  setPendingDeletes,
  splitPendingDeletes,
  type ConnectionRow,
  type PgDriver,
} from './connections-store.ts';
import {
  reconcileChannels,
  revokeChannel,
  pipedreamSlug,
  BROKERED_PROVIDERS,
  isBrokeredProvider,
  type BrokeredProvider,
} from './connect-channels.ts';
import { proxyAssetEnumerator } from './connect-assets.ts';
import {
  createPipedreamClient,
  pipedreamConfigured,
  pipedreamProxyTransport,
  type PipedreamDeps,
} from './pipedream.ts';
import { brokeredCredentials, isProxyAuthError, markBrokeredNeedsReauth } from './vault.ts';
import { gscQueryByDate, gscQueryByPage, gscQueryByQuery, joinGscToPaths, reconcileGscPages, type PathChannelRow } from './gsc-client.ts';
import { gbpPerformanceTotals } from './gbp-client.ts';
import { readSitemaps, submitSitemap } from './gsc-sitemap-service.ts';
import { gscReadCache } from './read-cache.ts';
import { ProxyUpstreamError } from './google-transport.ts';
import type { ConnectConfig, EnvMap } from './config.ts';
import type { Authz, RequireRole } from './authz.ts';

/**
 * The brokered-provider routes (Connect S1–S3 ported): the Pipedream connect
 * link, asset enumeration/selection, revoke, and the two data reads (GSC
 * searchAnalytics joined to rollup_daily_paths; GBP daily performance).
 * S14: `github` rides link / asset / revoke here for a Pipedream-custody row;
 * server.ts hands those over after its own role check (see `toBrokeredGithub`).
 * NOTHING GATES THIS FILE FROM OUTSIDE. It used to be `X-Owner-Token`, applied
 * once by the caller (server.ts); that secret is deleted (`docs/DESIGN.md`
 * §7.2), so a route added here without its own check is open.
 *
 * Every route here resolves `(user, workspace) -> role`
 * (docs/DESIGN.md §7.2, lib/authz.ts): writes require `owner`, reads require
 * `member`. The shared secret is still in front and still fail-closed, but it
 * only ever said that somebody holds the secret.
 *
 * CUSTODY IS NOT AUTHORIZATION, and this family is where the two are easiest to
 * confuse. No OAuth token enters this process — Pipedream injects the tenant's
 * credentials server-side and we only ever name an account id — which is a good
 * property and answers a different question. Through that custody, on somebody
 * else's tenancy, `link` mints a consent URL that binds a Google account into
 * their workspace, `asset` repoints which property their reports are read from,
 * and `revoke` cuts their connector off and parks a delete against their
 * Pipedream account.
 *
 * THE CHECK IS PER MATCHED ACTION, not per prefix: `/connect/:provider/:action`
 * is resolved by a regex below, and the provider is in the PATH while the
 * workspace is in the BODY.
 */

export interface BrokeredRouteDeps {
  env: EnvMap;
  config: ConnectConfig;
  store: PgDriver;
  fetchImpl: typeof fetch;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  /** 401 unauthenticated · 403 non-member · 403 member-when-owner-required. */
  requireRole: RequireRole;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Answer a refusal, and say `true` — the handler is done with this request. */
function refuse(res: http.ServerResponse, denied: Extract<Authz, { ok: false }>): true {
  json(res, denied.status, { error: denied.error });
  return true;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Window validation, the old app's rule: real YYYY-MM-DD dates, from <= to,
 *  and a bounded span so a typo cannot ask Google for a decade. */
function validWindow(from: string, to: string): boolean {
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) return false;
  const f = Date.parse(`${from}T00:00:00Z`);
  const t = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(f) || Number.isNaN(t) || f > t) return false;
  return t - f <= 366 * 24 * 3_600_000;
}

/** GBP's performance API answers quota/permission refusals for a client
 *  Google has not granted yet — a state of OUR access, not the owner's
 *  connection, so it is its own typed outcome and never needs_reauth. */
function isGrantPending(error: unknown): boolean {
  if (!(error instanceof ProxyUpstreamError)) return false;
  if (error.status === 429) return true;
  if (error.status !== 403 && error.status !== 400) return false;
  return ['permission_denied', 'resource_exhausted', 'quota'].some((t) =>
    error.token.toLowerCase().includes(t),
  );
}

export async function handleBrokeredRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: BrokeredRouteDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  const path = url.pathname;
  const { store, env, config, fetchImpl } = deps;
  const pd: PipedreamDeps = { env, environment: config.environment, fetchImpl };
  const client = createPipedreamClient(pd);

  /** Reconcile (when a broker exists), then the provider's row. Routes that
   *  read state go through here so a consent completed in another tab is
   *  picked up on the next poll without a deploy or a restart. */
  async function brokeredRow(
    ws: string,
    provider: BrokeredProvider,
  ): Promise<{ row: ConnectionRow | undefined; stale: boolean }> {
    let stale = false;
    if (client) {
      const result = await reconcileChannels(store, ws, config.environment, {
        client,
        enumerate: proxyAssetEnumerator(pd),
      });
      stale = result.stale;
    }
    const rows = await listConnections(store, ws, config.environment);
    // S14: custody is stated. `github` is the one provider with a native row
    // too, and the owner's installation is never this handler's to read.
    return { row: rows.find((r) => r.provider === provider && r.custody === 'pipedream'), stale };
  }

  /** The proxy-read error mapping, shared by enumeration and both data
   *  routes: auth-class flips the row and reads needs_reauth; a GBP grant
   *  refusal reads grant_pending; everything else is unavailable. Returns
   *  the JSON body to send, or null when the error is not a proxy refusal. */
  async function proxyFailure(
    ws: string,
    provider: BrokeredProvider,
    accountId: string,
    error: unknown,
  ): Promise<{ status: number; body: Record<string, unknown> } | null> {
    if (!(error instanceof ProxyUpstreamError)) return null;
    if (isProxyAuthError(error)) {
      await markBrokeredNeedsReauth(store, ws, provider, config.environment, accountId);
      return { status: 409, body: { status: 'needs_reauth' } };
    }
    if (isGrantPending(error)) return { status: 409, body: { status: 'grant_pending' } };
    console.error(`[connect-${provider}] proxy read failed`, error.status, error.token || '(unnamed)');
    return { status: 409, body: { status: 'unavailable' } };
  }

  // GET /connect/channels — reconcile + the brokered rows, for the cards.
  if (path === '/connect/channels' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    // A READ, so `member` — and checked BEFORE the reconcile, which calls the
    // broker. A refused caller must not be able to make us talk to Pipedream
    // about a workspace they have no role in.
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    let stale = false;
    if (client) {
      stale = (
        await reconcileChannels(store, ws, config.environment, {
          client,
          enumerate: proxyAssetEnumerator(pd),
        })
      ).stale;
    }
    const rows = await listConnections(store, ws, config.environment);
    json(res, 200, {
      broker_configured: pipedreamConfigured(env),
      stale,
      // `custody === 'pipedream'` since S14: a native github row carries the
      // installation id in `account_ref`, which `github-status.ts` deliberately
      // never returns — and this read must not become the way round that. The
      // partner's own account ids are withheld the same way (Connections
      // redesign, app audit 2026-09-30): the page reads none of them.
      rows: rows
        .filter((r) => (BROKERED_PROVIDERS as readonly string[]).includes(r.provider) && r.custody === 'pipedream')
        .map(({ pipedream_account_id: _p, account_ref: _a, pending_delete_account_id: _d, ...row }) => row),
    });
    return true;
  }

  // /connect/<provider>/<action> — everything below names a provider.
  const match = /^\/connect\/([a-z_]+)\/(link|asset|revoke|data|sitemaps|sitemaps\/submit)$/.exec(path);
  if (!match) return false;
  const provider = match[1]!;
  const action = match[2]!;
  // A provider outside the supported set is a real address asked about a
  // lane that does not exist here — 409, not 404 (the old app's gated-
  // provider answer: the provider is real and said so in the same breath).
  if (!isBrokeredProvider(provider)) {
    json(res, 409, { error: 'unknown_provider' });
    return true;
  }

  // POST /connect/:provider/link — mint the Pipedream connect link. NEVER
  // writes a row: a link handed out may be abandoned, denied, or left to
  // expire, and none of those should leave a trace; the row appears when
  // reconciliation SEES the account. The one write a successful mint makes
  // is lifting an unresolved revoke stamp (reconciliation refuses to bind
  // while it stands — the mint is the chosen clearing seam).
  if (action === 'link' && method === 'POST') {
    const body = await deps.readJson(req);
    const ws = deps.workspaceFrom(url, body);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    // OWNER, and before the broker is called: the URL this mints is a consent
    // page that binds a Google account INTO THIS WORKSPACE. Handing one to a
    // stranger is a back door that leaves no row until it has already been used.
    const authz = await deps.requireRole(req, ws, 'connections');
    if (!authz.ok) return refuse(res, authz);
    // S14. One row per (workspace, github): a workspace already on the private
    // GitHub App keeps it. Refused BEFORE the mint, so no consent page exists
    // that could bind a second custody over a live installation.
    if (provider === 'github') {
      const rows = await listConnections(store, ws, config.environment);
      if (rows.some((r) => r.provider === provider && r.custody === 'native' && r.status !== 'disconnected')) {
        return json(res, 409, { error: 'github_app_connected' }), true;
      }
    }
    if (!client) return json(res, 503, { error: 'pipedream_not_configured' }), true;
    try {
      const minted = await client.mintConnectToken(ws);
      await clearRevokeRequested(store, ws, provider, config.environment);
      // The Connect Link page needs to be told WHICH app the person is
      // consenting to — without the slug it lands on an app picker.
      const link = new URL(minted.connect_link_url);
      link.searchParams.set('app', pipedreamSlug(provider));
      return json(res, 200, { url: link.toString(), expires_at: minted.expires_at }), true;
    } catch {
      // Typed and retryable: the card offers Connect again, no state moved.
      return json(res, 502, { error: 'mint_failed' }), true;
    }
  }

  // GET /connect/:provider/asset — the fresh enumeration the picker shows.
  if (action === 'asset' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    const { row } = await brokeredRow(ws, provider);
    if (row?.status !== 'connected' || !row.account_ref) {
      return json(res, 409, { error: 'not_connected' }), true;
    }
    try {
      const choices = await proxyAssetEnumerator(pd)(ws, provider, row.account_ref);
      return json(res, 200, {
        asset_ref: row.asset_ref,
        asset_label: row.asset_label,
        choices,
      }), true;
    } catch (error) {
      const failure = await proxyFailure(ws, provider, row.account_ref, error);
      if (failure) return json(res, failure.status, failure.body), true;
      throw error;
    }
  }

  // POST /connect/:provider/asset — store the pick, validated against a
  // FRESH enumeration: the row can only ever name an asset the account
  // really exposes, and the label stored is the enumeration's own.
  if (action === 'asset' && method === 'POST') {
    const body = await deps.readJson(req);
    const ws = deps.workspaceFrom(url, body);
    const assetRef = body?.asset_ref;
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    // Repoints which property every report for this workspace is read from.
    const authz = await deps.requireRole(req, ws, 'connections');
    if (!authz.ok) return refuse(res, authz);
    if (
      typeof assetRef !== 'string' ||
      assetRef.length === 0 ||
      assetRef.length > 500 ||
      /\s/.test(assetRef)
    ) {
      return json(res, 400, { error: 'invalid_asset' }), true;
    }
    const { row } = await brokeredRow(ws, provider);
    if (row?.status !== 'connected' || !row.account_ref) {
      return json(res, 409, { error: 'not_connected' }), true;
    }
    try {
      const choices = await proxyAssetEnumerator(pd)(ws, provider, row.account_ref);
      const choice = choices.find((c) => c.id === assetRef);
      if (!choice) return json(res, 400, { error: 'invalid_asset' }), true;
      const stored = await setConnectionAsset(
        store, ws, provider, config.environment, choice.id, choice.label, row.account_ref,
      );
      // The account-guarded write matched nothing: a reconnect rebound the
      // row mid-request. Never claim success for a write that did not land.
      if (!stored) return json(res, 409, { error: 'not_connected' }), true;
      // CVL-551: the account's permission on the property picked (only a siteOwner is the owner's verified site).
      await setConnectionAssetPermission(store, ws, provider, config.environment, choice.id, choice.permission ?? null);
      gscReadCache.forget(`${config.environment}|${ws}|`); // the kept read named the old property
      return json(res, 200, { asset_ref: choice.id, asset_label: choice.label }), true;
    } catch (error) {
      const failure = await proxyFailure(ws, provider, row.account_ref, error);
      if (failure) return json(res, failure.status, failure.body), true;
      throw error;
    }
  }

  // POST /connect/:provider/revoke — the row flips FIRST and is
  // authoritative; the Pipedream deletes ride the park-and-retry pass.
  if (action === 'revoke' && method === 'POST') {
    const body = await deps.readJson(req);
    const ws = deps.workspaceFrom(url, body);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    // Cuts the workspace's connector off AND parks a delete against their
    // Pipedream account. Not undoable from here by anyone but them.
    const authz = await deps.requireRole(req, ws, 'connections');
    if (!authz.ok) return refuse(res, authz);
    gscReadCache.forget(`${config.environment}|${ws}|`); // the row flips first; nothing kept may outlive it
    if (!client) {
      // No broker to confirm deletes against: flip the row, park the known
      // account with the revoke stamp, and say the cleanup is incomplete —
      // the next reconciliation with a configured broker retries it.
      const rows = await listConnections(store, ws, config.environment);
      const row = rows.find((r) => r.provider === provider);
      const parked = [
        ...new Set([
          ...splitPendingDeletes(row?.pending_delete_account_id),
          ...(row?.pipedream_account_id ? [row.pipedream_account_id] : []),
        ]),
      ];
      await disconnectConnection(store, ws, provider, config.environment);
      await setPendingDeletes(store, ws, provider, config.environment, parked, true);
      return json(res, 200, { revoke_incomplete: true }), true;
    }
    const outcome = await revokeChannel(store, ws, provider, config.environment, client);
    return json(res, 200, outcome), true;
  }

  // GET /connect/google_search_console/sitemaps — the Indexing tab's read
  // (owner decisions Q48/Q49): every sitemap Google has for the property, or
  // `?path=` one (the re-check after a submit), plus the stored inspection
  // facts. A read of the customer's own Google data: `member`, before any
  // broker or Google call.
  if (action === 'sitemaps' && method === 'GET' && provider === 'google_search_console') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    const out = await readSitemaps({ store, pd, environment: config.environment }, ws, {
      path: url.searchParams.get('path'),
    });
    return json(res, out.status, out.body), true;
  }

  // POST /connect/google_search_console/sitemaps/submit — the one write on
  // the customer's Search Console: a preview unless `confirm: true`. It acts
  // on their Google property, so it takes the `connections` right, like
  // choosing which property reports read from.
  if (action === 'sitemaps/submit' && method === 'POST' && provider === 'google_search_console') {
    const body = await deps.readJson(req);
    const ws = deps.workspaceFrom(url, body);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    const authz = await deps.requireRole(req, ws, 'connections');
    if (!authz.ok) return refuse(res, authz);
    const feedpath = typeof body?.feedpath === 'string' ? body.feedpath : null;
    const out = await submitSitemap({ store, pd, environment: config.environment }, ws, {
      feedpath,
      confirm: body?.confirm === true,
      actor: { kind: 'person', userId: authz.account.userId },
    });
    return json(res, out.status, out.body), true;
  }

  // GET /connect/google_search_console/data — searchAnalytics by page joined
  // to rollup_daily_paths, plus the top-queries display read.
  if (action === 'data' && method === 'GET' && provider === 'google_search_console') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    // A read of THE CUSTOMER'S OWN GOOGLE DATA, through our proxy. `member`,
    // and in front of the vault so a refused caller never causes a proxied
    // call on their credentials.
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    const from = url.searchParams.get('from') ?? '';
    const to = url.searchParams.get('to') ?? '';
    if (!validWindow(from, to)) return json(res, 400, { error: 'bad_window' }), true;
    // Kept five minutes per (workspace, window) — read-cache.ts. Checked after
    // the role gate and before the vault, whose every call writes two rows.
    const onlyQueries = url.searchParams.get('only') === 'queries';
    const cacheKey = `${config.environment}|${ws}|${from}|${to}|${onlyQueries ? 'queries' : 'all'}`;
    const kept = gscReadCache.get(cacheKey);
    if (kept) return json(res, 200, kept), true;

    const vault = await brokeredCredentials(store, ws, provider, config.environment);
    // CVL-388 QA-012b: no property, or none picked, is a state of the site — a 200 with its status, like Business
    // Profile's. As a 409 it was a console error on every Traffic load of a site without Search Console.
    if (vault.status !== 'credentials') return json(res, 200, { status: vault.status, provider }), true;
    const accountId = String(vault.credentials.account_id);

    try {
      const transport = pipedreamProxyTransport(pd, ws, accountId);
      const win = { startDate: from, endDate: to };
      // SEO-1 story 20: the SEO room reads pages and days from the capture
      // (gsc-stored.ts) and asks here ONLY for the search terms the capture
      // does not hold, and only when the owner presses for them.
      if (onlyQueries) {
        const queries = await gscQueryByQuery(transport, vault.asset_ref, win);
        const body = {
          status: 'ok', provider, site: vault.asset_ref, from, to, data_state: 'final',
          queries: queries.sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions),
        };
        gscReadCache.set(cacheKey, body);
        return json(res, 200, body), true;
      }
      const [pageRows, queryRows, dayRows, pathRows] = await Promise.all([
        gscQueryByPage(transport, vault.asset_ref, win),
        gscQueryByQuery(transport, vault.asset_ref, win),
        // The time axis. The page and query reads are both snapshots and
        // cannot answer whether search is getting better or worse.
        gscQueryByDate(transport, vault.asset_ref, win),
        store.query<PathChannelRow & { sessions: string | number }>(
          `SELECT path, channel,
                  SUM(sessions)::int AS sessions,
                  CASE WHEN SUM(sessions) > 0
                       THEN (SUM(engaged_ms_total) / SUM(sessions))::int ELSE 0 END AS engaged_ms_avg,
                  SUM(conversions)::int AS conversions,
                  SUM(crashes)::int AS crashes
             FROM rollup_daily_paths
            WHERE workspace_id = $1 AND day BETWEEN $2::date AND $3::date
            GROUP BY path, channel`,
          [ws, from, to],
        ),
      ]);
      const pages = joinGscToPaths(reconcileGscPages(pageRows), pathRows);
      const clicks = pageRows.reduce((a, r) => a + r.clicks, 0);
      const impressions = pageRows.reduce((a, r) => a + r.impressions, 0);
      const body = {
        status: 'ok',
        provider,
        site: vault.asset_ref,
        from,
        to,
        // dataState 'final' — Google finalizes its numbers about two days
        // late; the display says so in the caption.
        data_state: 'final',
        totals: {
          clicks,
          impressions,
          ctr: impressions > 0 ? clicks / impressions : 0,
          position:
            impressions > 0
              ? pageRows.reduce((a, r) => a + r.position * r.impressions, 0) / impressions
              : 0,
        },
        queries: queryRows.sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions),
        // Oldest first, finalized days only — a short series is a young
        // window, not a decline.
        daily: dayRows,
        pages,
      };
      gscReadCache.set(cacheKey, body);
      return json(res, 200, body), true;
    } catch (error) {
      const failure = await proxyFailure(ws, provider, accountId, error);
      if (failure) return json(res, failure.status, failure.body), true;
      throw error;
    }
  }

  // GET /connect/google_business_profile/data — the daily performance
  // metrics, or the honest grant_pending state when Google has not granted
  // this OAuth client the Performance API yet.
  if (action === 'data' && method === 'GET' && provider === 'google_business_profile') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    // from/to optional: default the trailing 28 full days.
    const today = new Date().toISOString().slice(0, 10);
    const to = url.searchParams.get('to') ?? today;
    const from =
      url.searchParams.get('from') ??
      new Date(Date.parse(`${to}T00:00:00Z`) - 27 * 24 * 3_600_000).toISOString().slice(0, 10);
    if (!validWindow(from, to)) return json(res, 400, { error: 'bad_window' }), true;

    const vault = await brokeredCredentials(store, ws, provider, config.environment);
    // CVL-388 QA-012: no profile, or none picked, is a state of the site, said like grant_pending — a 200
    // with its status. As a 409 it was a console error on every Traffic load of a site without one.
    if (vault.status !== 'credentials') return json(res, 200, { status: vault.status, provider }), true;
    const accountId = String(vault.credentials.account_id);

    try {
      const transport = pipedreamProxyTransport(pd, ws, accountId);
      const totals = await gbpPerformanceTotals(transport, vault.asset_ref, {
        startDate: from,
        endDate: to,
      });
      return json(res, 200, {
        status: 'ok',
        provider,
        location: vault.asset_ref,
        from,
        to,
        totals,
      }), true;
    } catch (error) {
      if (isGrantPending(error)) {
        // Not a failure and not the owner's connection: OUR OAuth client is
        // waiting on Google's grant. A 200-shaped typed state, not an error.
        return json(res, 200, { status: 'grant_pending', provider }), true;
      }
      const failure = await proxyFailure(ws, provider, accountId, error);
      if (failure) return json(res, failure.status, failure.body), true;
      throw error;
    }
  }

  return false;
}
