// Channels (Connections) page logic — pure, no fetch, no JSX, so the
// state→action and error→state mappings are vitest-seamed
// (apps/web/tests/channels-logic.test.ts). The component stays mechanical.

// The write-capable connect service (apps/connect-server). Local dev talks to
// the loopback listener; the staging build passes VITE_CONNECT_BASE='' so every
// call stays same-origin and the rewrites route it through the wrapper.
export const CONNECT_BASE = import.meta.env.VITE_CONNECT_BASE ?? 'http://127.0.0.1:8788';


/**
 * The state machine for ANY provider row (GitHub native, or the brokered
 * Google ones): disconnected / needs_reauth / needs_asset / ready. No row (or a
 * status we don't act on) is 'disconnected'. An empty asset_ref on a connected
 * row means the link happened but nobody picked what it should use yet.
 */
export function providerCardState(row, provider) {
  if (!row || row.provider !== provider) return 'disconnected';
  if (row.status === 'needs_reauth') return 'needs_reauth';
  if (row.status !== 'connected') return 'disconnected';
  return row.asset_ref ? 'ready' : 'needs_asset';
}

/**
 * S14 — WHICH GITHUB LANE THE CARD OFFERS (MVP-LAUNCH D14).
 *
 * Everyone new connects GitHub through our connection partner (Pipedream). The
 * private GitHub App stays for the workspace already installed on it, and a
 * native row keeps that lane in EVERY status: a person who disconnected
 * reconnects the way they connected. The server holds the same line — it mints
 * no partner link over a live installation (`github_app_connected`).
 */
export function githubLane(row) {
  return row?.provider === 'github' && row.custody === 'native' ? 'native' : 'pipedream';
}

/** The route that starts a connect on each lane, and the field of its answer
 *  that carries the address to open. */
export function githubConnectCall(lane) {
  return lane === 'native'
    ? { path: '/connect/github/install', field: 'install_url' }
    : { path: '/connect/github/link', field: 'url' };
}

/**
 * THE MEASURED LIST OF WHAT GITHUB'S CONSENT SCREEN ASKS FOR ON THE PIPEDREAM
 * LANE. `null` = NOT MEASURED YET. Pipedream's app catalogue does not publish
 * the scopes its GitHub app requests, and no real connect has been read.
 *
 * Record it HERE after the first real connect (docs/MVP-LAUNCH.md, S14's last
 * line), as the plain strings GitHub's screen showed — and only then let the
 * GitHub lines in connectionsPage.js (PROVIDERS.github) name them. Until then
 * they are written to be true whatever the list turns out to be, and
 * connections-page.test.ts pins both halves: this stays null, the copy stays
 * free of any permission word.
 */
export const GITHUB_PIPEDREAM_SCOPES_MEASURED = null;

/** The GBP grant-pending line: the link is real, OUR client is waiting on
 *  Google. Said as a state, never as an error the owner caused. One wording for
 *  Connections and Analytics (Connections redesign, app audit 2026-09-30). */
export const GRANT_PENDING_LINE =
  'The link works, but Google has not yet let Convertlyft read Business Profile data. ' +
  'That approval is pending on our side with Google; there is nothing for you to fix.';

/**
 * Maps a connect-service answer to the honest UI state for it, or null when
 * the call succeeded. `status` is the HTTP status, `body` the parsed JSON
 * (may be null), and a fetch that threw (service down, DNS, refused) comes in
 * as status 0 — the card then says the service isn't running rather than
 * pretending the provider is broken.
 */
export function serviceFailure(status, body) {
  if (status >= 200 && status < 300) return null;
  if (status === 0) return 'service_down';
  // 401 (no valid session) and 403 (signed in, not this workspace's owner) are
  // ONE state on purpose: the card cannot tell them apart from the status alone,
  // and guessing wrong is worse than saying both. This used to be 'token' — a
  // stale shared secret the page silently re-fetched — and there is nothing to
  // re-fetch any more, so it is a sentence rather than a recovery.
  if (status === 401 || status === 403) return 'not_permitted';
  if (status === 503 && body?.error === 'github_app_not_configured') return 'not_configured';
  if (status === 503 && body?.error === 'pipedream_not_configured') return 'broker_unconfigured';
  if (status === 502 && body?.error === 'mint_failed') return 'mint_failed';
  if (status === 409 && body?.status === 'grant_pending') return 'grant_pending';
  if (status === 409 && (body?.status === 'needs_selection' || body?.error === 'not_connected')) {
    return 'needs_selection';
  }
  if (status === 409 && body?.status === 'needs_reauth') return 'needs_reauth';
  return 'unavailable';
}

/** One sentence for a push answer. `opened`/`already_open` carry a url the
 *  card links out to; `refused` carries the injector's own reason. */
export function pushSummary(result) {
  if (!result || typeof result !== 'object') return null;
  if (result.status === 'opened') return { text: 'Draft pull request opened — a person merges it.', url: result.url ?? null };
  if (result.status === 'already_open') {
    return { text: 'A draft pull request is already open for this — nothing new was pushed.', url: result.url ?? null };
  }
  if (result.status === 'refused') return { text: `Nothing pushed — ${result.reason ?? 'the change was refused'}.`, url: null };
  return null;
}
