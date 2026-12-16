/**
 * INSTALL — the make-or-break minute (`docs/DESIGN.md` §8), server side.
 *
 *   GET  /connect/install/tag?ws      member  the line to paste, the paragraph
 *                                             to hand a site builder, where a
 *                                             draft pull request could go, and
 *                                             the Shopify pixel for purchases
 *   GET  /connect/install/detect?ws   member  what the site is built with, read
 *                                             off the site, and the resulting
 *                                             order of the three paths
 *   POST /connect/install/check       owner   the nonce round trip against the
 *                                             real collector
 *
 * THERE IS NO SERVICE-WIDE GATE IN FRONT OF THIS FILE. `X-Owner-Token` is
 * deleted (`docs/DESIGN.md` §7.2) and every route below carries its OWN
 * `requireRole`. A NEW ROUTE ADDED HERE WITHOUT THAT CALL IS OPEN. Its refusal
 * cases belong in `tests/install-authz.test.ts`.
 *
 * WHY `detect` IS A MEMBER READ AND `check` IS AN OWNER ACTION. `detect` makes
 * one HTTP GET to the workspace's OWN recorded homepage — a public page, read
 * with no credential, executing nothing. `check` sends a request to the
 * collector CARRYING THE WORKSPACE'S KEY, and a request made under a tenant's
 * key is a tenant action. The split is the same one `heatmap-routes.ts` draws:
 * reads at `member`, anything that acts as the workspace at `owner`.
 *
 * THE URL IS NEVER TAKEN FROM THE REQUEST. Both outbound fetches use
 * `workspaces.site_url` and nothing else, so no shape of request body can point
 * our server at an address the workspace did not record. Same rule, same
 * reason, as `heatmap-routes.ts`.
 *
 * THAT IS ONLY HALF THE SSRF BOUNDARY, and saying it was the whole of it would
 * be the mistake. `site_url` is itself owner-supplied, so "it came from the row"
 * says nothing about where it points — an owner can record
 * `http://169.254.169.254/` and ask this process, which holds the database
 * credentials, to go and fetch it. The other half is in `readSite`: every hop,
 * including the ones a redirect chooses, is judged by
 * `packages/operator/src/ssrf-guard.ts`, the same guard the heatmap capture
 * cron uses.
 *
 * WHY THE DETECT ANSWER IS CACHED. The room asks for it on load, and a room
 * that is opened and re-opened would otherwise send a burst of requests at the
 * [removed when published: a note that named a real site or a private business detail]
 * vendor firewalled. Sixty seconds, in process, keyed by workspace; the same
 * shape `apps/web/server.mjs` uses for its own reads.
 */

import { GITHUB_CONNECTOR } from '../../../packages/db/src/features.ts';
import { randomUUID } from 'node:crypto';
import type http from 'node:http';
import type { RequireRole } from './authz.ts';
import type { PgDriver } from './connections-store.ts';
import { PLATFORM_PLACEMENTS, orderPaths, type StackReport } from './install-detect.ts';
import { aiBuilderPrompt } from './install-prompt.ts';
import {
  DEFAULT_COLLECTOR,
  probeCollector,
  readSite,
  verifyInstall,
  type InstallFault,
} from './install-verify.ts';
import { detectStack } from './install-detect.ts';
import { readSwapLine, type SwapLineCheck } from './swap-line.ts';
import type { AddressLookup } from '../../../packages/operator/src/ssrf-guard.ts';
import { shopifyPixel } from './shopify-pixel.ts';
import { gtmSnippet, installSnippet, wordpressConnectUrl, type FunnelTemplate } from './snippet.ts';

export interface InstallRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
  /** Injected so tests never touch the network. */
  fetchImpl?: typeof fetch;
  /** Injected so a staging deployment verifies against its own collector. */
  collector?: string;
  /**
   * Name resolution for the SSRF guard. Injected ONLY so a test can decide what
   * a fixture hostname resolves to — the guard itself is never bypassed, which
   * is the difference between testing it and switching it off.
   */
  lookup?: AddressLookup;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

interface Snapshot {
  public_key: string;
  site_url: string | null;
  funnel_template: FunnelTemplate | null;
  name: string;
}

async function snapshot(store: PgDriver, ws: string): Promise<Snapshot | null> {
  const rows = await store.query<Snapshot>(
    'SELECT public_key, site_url, funnel_template, name FROM workspaces WHERE id = $1',
    [ws],
  );
  return rows[0] ?? null;
}

/** Whether a repository is connected, so the room never offers a draft pull
 *  request it cannot open. */
async function repoConnected(store: PgDriver, ws: string): Promise<boolean> {
  if (!GITHUB_CONNECTOR) return false; // switched off (features.ts): never offered, whatever is stored
  const rows = await store.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM connections
      WHERE workspace_id = $1 AND provider = 'github'
        AND status = 'connected' AND asset_ref IS NOT NULL`,
    [ws],
  );
  return (rows[0]?.n ?? 0) > 0;
}

const DETECT_TTL_MS = 60_000;
const detectCache = new Map<string, { at: number; siteUrl: string | null; body: unknown }>();

/** Exposed for tests: a cached answer must never outlive the row it described. */
export function clearDetectCache(): void {
  detectCache.clear();
}

export async function handleInstallRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: InstallRouteDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  // Undefined in production: readSite/verifyInstall then default to pinnedFetch (SEC-03).
  // Never fall back to the global fetch here — it re-resolves the name after the guard.
  const fetchImpl = deps.fetchImpl;
  const collector = deps.collector ?? DEFAULT_COLLECTOR;

  if (url.pathname === '/connect/install/tag' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) return json(res, authz.status, { error: authz.error }), true;

    const row = await snapshot(deps.store, ws);
    if (!row) return json(res, 404, { error: 'no_such_workspace' }), true;

    json(res, 200, {
      workspace_id: ws,
      workspace_name: row.name,
      public_key: row.public_key,
      site_url: row.site_url,
      funnel_template: row.funnel_template,
      collector,
      snippet: installSnippet(row.public_key, row.funnel_template),
      // Tag Manager drops a pasted script's data- attributes; its own version of the tag (snippet.ts).
      gtm_snippet: gtmSnippet(row.public_key, row.funnel_template),
      // The stack is not known at this route — the paragraph names a place to
      // look rather than a file, and `detect` returns a sharper one.
      ai_builder_prompt: aiBuilderPrompt({
        publicKey: row.public_key,
        template: row.funnel_template,
        stackId: null,
        siteUrl: row.site_url,
      }),
      repo_connected: await repoConnected(deps.store, ws),
      // S6: the second paste a Shopify store needs for purchases. Sent to every
      // workspace — the stack is not known at this route, and the room shows it
      // only when `detect` says Shopify. It carries the public key and nothing
      // else, which is why it may ride a member read.
      shopify_pixel: shopifyPixel(row.public_key),
    });
    return true;
  }

  if (url.pathname === '/connect/install/detect' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) return json(res, authz.status, { error: authz.error }), true;

    const row = await snapshot(deps.store, ws);
    if (!row) return json(res, 404, { error: 'no_such_workspace' }), true;

    // The row is read BEFORE the cache is trusted: an answer about the address
    // the workspace used to have is an answer about a different site. The cache
    // exists to spare the owner's site, not our own database.
    const cached = detectCache.get(ws);
    if (cached && cached.siteUrl === row.site_url && Date.now() - cached.at < DETECT_TTL_MS) {
      json(res, 200, cached.body);
      return true;
    }

    const connected = await repoConnected(deps.store, ws);
    let report: StackReport | null = null;
    let fault: InstallFault | null = null;
    // Whether this line can show a swap, and the site's own line changed so it
    // can (lib/swap-line.ts). The Swaps room's site check reads it.
    let swapReady: SwapLineCheck | null = null;

    if (row.site_url === null || row.site_url.trim() === '') {
      fault = 'no_site_url';
    } else {
      const read = await readSite(row.site_url, fetchImpl, deps.lookup);
      if (!read.ok) {
        fault = read.fault;
      } else {
        report = detectStack({
          url: row.site_url,
          finalUrl: read.read.finalUrl,
          status: read.read.status,
          html: read.read.html,
          headers: read.read.headers,
          publicKey: row.public_key,
        });
        swapReady = readSwapLine(read.read.html, row.public_key);
      }
    }

    // The order is decided even when the read failed: the three paths still
    // exist, and a screen that shows nothing because a fetch timed out is worse
    // than a screen in its default order saying the read did not work.
    const order =
      report === null
        ? {
            order: ['paste', 'ai-builder', 'pull-request'] as const,
            because:
              'We could not read the site just now, so these are in the order that works most often.',
            platform: null,
          }
        : orderPaths(report, connected);
    const primary = report?.stacks.find((s) => s.kind === 'hosted' || s.kind === 'code') ?? null;

    const body = {
      workspace_id: ws,
      checked_at: new Date().toISOString(),
      site_url: row.site_url,
      fault,
      report,
      order: { order: [...order.order], because: order.because, platform: order.platform },
      repo_connected: connected,
      platforms: PLATFORM_PLACEMENTS,
      // Sharpened by what we just found: the paragraph now names this stack's
      // own file rather than "whichever file renders the shared head".
      ai_builder_prompt: aiBuilderPrompt({
        publicKey: row.public_key,
        template: row.funnel_template,
        stackId: primary?.id ?? null,
        siteUrl: row.site_url,
      }),
      snippet: installSnippet(row.public_key, row.funnel_template),
      // Tag Manager drops a pasted script's data- attributes; its own version of the tag (snippet.ts).
      gtm_snippet: gtmSnippet(row.public_key, row.funnel_template),
      // WordPress Connect: the plugin's settings page on their site, key in the link (snippet.ts). It rides this
      // answer, not `tag`: the wizard reads `tag` once, before a new sign-up has saved an address. Where the read
      // was redirected (www, https) is where the site lives, so the link starts there.
      wordpress_connect_url: wordpressConnectUrl(report?.finalUrl ?? row.site_url, row.public_key),
      swap_ready: swapReady,
    };
    detectCache.set(ws, { at: Date.now(), siteUrl: row.site_url, body });
    json(res, 200, body);
    return true;
  }

  if (url.pathname === '/connect/install/check' && method === 'POST') {
    const body = await deps.readJson(req);
    const ws = deps.workspaceFrom(url, body);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    /**
     * OWNER, and in front of the workspace read. This route sends a request to
     * the collector carrying the workspace's own key; a refused caller must
     * never learn whether that key exists, whether the workspace has an address
     * recorded, or what the site is built with.
     */
    const authz = await deps.requireRole(req, ws, 'connections');
    if (!authz.ok) return json(res, authz.status, { error: authz.error }), true;

    const row = await snapshot(deps.store, ws);
    if (!row) return json(res, 404, { error: 'no_such_workspace' }), true;

    const nonce = randomUUID();
    const report = await verifyInstall(
      { siteUrl: row.site_url, publicKey: row.public_key, nonce, collector, lookup: deps.lookup },
      fetchImpl,
    );

    /**
     * THE PRODUCT PROVES ITS OWN EXCLUSION, rather than asking to be believed.
     *
     * The probe is sent under an agent the collector's shared bot denylist
     * matches, so `/api/ingest` answers 202 and writes nothing. This reads the
     * workspace's own events back and confirms the nonce is not among them. It
     * is one indexed lookup on `(workspace_id, event_id)` — the same pair the
     * collector dedupes on — and it turns "we mark the test hit as excluded"
     * into a sentence the room can put a measurement behind.
     */
    const stored = await deps.store.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM events_v2 WHERE workspace_id = $1 AND event_id = $2',
      [ws, nonce],
    );
    const rowsStored = stored[0]?.n ?? 0;

    json(res, 200, {
      workspace_id: ws,
      checked_at: report.checkedAt,
      fault: report.fault,
      report: report.site,
      probe:
        report.probe === null
          ? null
          : {
              nonce: report.probe.nonce,
              collector: report.probe.collector,
              status: report.probe.status,
              accepted: report.probe.accepted,
              fault: report.probe.fault,
            },
      /** Measured, not asserted: rows in this workspace carrying the nonce. */
      verification_rows_stored: rowsStored,
    });
    return true;
  }

  return false;
}

/** Re-exported so `server.ts` can build the probe without importing two files. */
export { probeCollector };
