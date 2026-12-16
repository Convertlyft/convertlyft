import type { ConnectConfig, EnvMap } from './config.ts';
import { listConnections, type ConnectionRow, type PgDriver } from './connections-store.ts';
import { mintInstallationToken, type MintOptions } from './connect-native.ts';
import { createGitHubClient, tokenRequest, type GithubRequest } from './github-app-client.ts';
import type { ProxyTransport } from './google-transport.ts';
import { pipedreamConfigured, pipedreamProxyFetch, type PipedreamDeps } from './pipedream.ts';
import type { PullRequestClient } from './repo-pr.ts';
import { brokeredCredentials, vaultCredentials, type VaultCredentialsResult } from './vault.ts';
import { vendorUrl } from './vendor-endpoints.ts';

/**
 * S14 — GITHUB, WHICHEVER CUSTODY THE ROW SAYS (MVP-LAUNCH D14).
 *
 * Two lanes reach the same REST API. `native` is the private GitHub App: an
 * installation token minted from our own key, sent straight to api.github.com.
 * `pipedream` is everyone new: the person consents at Pipedream, and every call
 * rides the Connect proxy, which injects their credentials on Pipedream's side.
 * On that lane NO GITHUB TOKEN EVER EXISTS IN THIS PROCESS — `include_credentials`
 * is not called here or anywhere else in this service.
 *
 * THIS FILE IS THE ONE PLACE THAT READS `custody` TO DECIDE. Every consumer —
 * push, scan, the content push, Ask's can-push probe — asks here and gets a
 * `GithubRequest` and a `PullRequestClient` back. What sits above them (draft
 * only, the diff guard, the path allowlist, the deterministic branch) cannot
 * tell which lane is underneath, which is the point.
 *
 * ONE REPOSITORY, ENFORCED HERE. A native installation can only reach the
 * repositories the owner ticked on GitHub's own screen. An OAuth grant has no
 * such fence: it reaches whatever the person can. So the fence is ours — what
 * this file hands out is pinned to the row's chosen repository and refuses any
 * other path BEFORE a request is built. Both lanes are pinned; on native it
 * never fires, and one rule is easier to trust than a rule with an exception.
 */

/** GitHub refuses a request with no User-Agent. Node's fetch sends one on the
 *  native lane; through the proxy nothing is known to, so this one is forwarded. */
const PROXY_HEADERS = {
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
  'user-agent': 'convertlyft',
} as const;

/** The Pipedream transport: the same path, through the Connect proxy. */
export function proxyGithubRequest(pd: PipedreamDeps, workspaceId: string, accountId: string): GithubRequest {
  const proxied = pipedreamProxyFetch(pd, workspaceId, accountId, 'github');
  return (path, init = {}) =>
    proxied(vendorUrl('github', path), {
      method: init.method,
      headers: PROXY_HEADERS,
      body: typeof init.body === 'string' ? init.body : undefined,
    });
}

/** `owner/repo`, and only that — the shape `asset_ref` holds on both lanes. */
const REPO_RE = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;

/**
 * The fence. Throws rather than answering a Response: a caller reaching outside
 * the chosen repository is a bug or an attack, never a state to render, and a
 * throw cannot be mistaken for GitHub having said no.
 */
export function pinnedToRepository(request: GithubRequest, assetRef: string): GithubRequest {
  const root = `/repos/${assetRef}`;
  return async (path, init) => {
    const inside = REPO_RE.test(assetRef) && (path === root || path.startsWith(`${root}/`) || path.startsWith(`${root}?`));
    if (!inside) throw new Error('refused: not the chosen repository');
    return request(path, init);
  };
}

export interface GithubCustodyDeps {
  store: PgDriver;
  config: ConnectConfig;
  env: EnvMap;
  fetchImpl: typeof fetch;
  mintOpts: MintOptions;
}

/**
 * The transport for a row ALREADY known to be connected and bound — no vault,
 * no usage row. Ask's probe comes through here for the reason it always gave:
 * a question that used nothing must not be metered as a retrieval.
 */
export async function githubRequestForRow(
  row: ConnectionRow,
  workspaceId: string,
  deps: Pick<GithubCustodyDeps, 'config' | 'env' | 'fetchImpl' | 'mintOpts'>,
): Promise<{ ok: true; request: GithubRequest } | { ok: false; reason: 'revoked' | 'unavailable' }> {
  if (!row.account_ref || !row.asset_ref) return { ok: false, reason: 'unavailable' };
  if (row.custody === 'pipedream') {
    // OUR missing configuration, never the owner's revocation.
    if (!pipedreamConfigured(deps.env)) return { ok: false, reason: 'unavailable' };
    const pd: PipedreamDeps = { env: deps.env, environment: deps.config.environment, fetchImpl: deps.fetchImpl };
    return { ok: true, request: pinnedToRepository(proxyGithubRequest(pd, workspaceId, row.account_ref), row.asset_ref) };
  }
  const minted = await mintInstallationToken(row.account_ref, deps.mintOpts);
  if (!minted.ok) return { ok: false, reason: minted.reason };
  return {
    ok: true,
    request: pinnedToRepository(tokenRequest(async () => minted.token, deps.fetchImpl), row.asset_ref),
  };
}

export type GithubAccess =
  | {
      status: 'credentials';
      custody: ConnectionRow['custody'];
      /** `owner/repo` — the one repository everything below is pinned to. */
      asset_ref: string;
      request: GithubRequest;
      client: PullRequestClient;
    }
  | Exclude<VaultCredentialsResult, { status: 'credentials' }>;

/**
 * THE FACTORY. The vault's closed five-outcome mapping, on whichever branch the
 * row's custody names, and — for `credentials` — the client to use. Metered
 * exactly as each vault branch already meters: one retrieval row per call.
 */
export async function githubFor(workspaceId: string, deps: GithubCustodyDeps): Promise<GithubAccess> {
  const { store, config, env, mintOpts } = deps;
  const rows = await listConnections(store, workspaceId, config.environment);
  const row = rows.find((r) => r.provider === 'github');

  let vault: VaultCredentialsResult;
  if (row?.custody === 'pipedream') {
    // Asked BEFORE the vault, so a lane we cannot serve is never metered as a
    // retrieval that happened.
    if (row.status === 'connected' && !pipedreamConfigured(env)) {
      console.error('[connect-github] pipedream-custody row, but Pipedream is not configured');
      return { status: 'unavailable' };
    }
    vault = await brokeredCredentials(store, workspaceId, 'github', config.environment);
  } else {
    vault = await vaultCredentials(store, workspaceId, config.environment, mintOpts);
  }
  if (vault.status !== 'credentials' || !row) return vault.status === 'credentials' ? { status: 'unavailable' } : vault;

  // The native vault has just minted, so this second ask rides the token cache:
  // one call to GitHub, not two.
  const resolved = await githubRequestForRow(row, workspaceId, deps);
  if (!resolved.ok) return { status: 'unavailable' };
  return {
    status: 'credentials',
    custody: row.custody,
    asset_ref: vault.asset_ref,
    request: resolved.request,
    client: createGitHubClient(resolved.request),
  };
}

/** GitHub's own page cap, and ours on how many pages one listing may cost. */
const REPO_PAGE_SIZE = 100;
const MAX_REPO_PAGES = 10;

/**
 * The repositories the person could pick, on the Pipedream lane.
 *
 * `/user/repos`, because `/installation/repositories` exists only for an App
 * installation. GitHub's consent screen on this lane offers no repository
 * choice, so the choice happens in OUR screen — and this is its list: what the
 * person owns, collaborates on, or reaches through an organisation, narrowed to
 * the ones they can PUSH to. A repository they can only read could never take a
 * draft pull request's branch, so offering it would be offering a failure.
 *
 * `id` and `label` are `owner/name`, the same string the native list uses, so
 * `asset_ref` is one shape on both lanes. Capped and paginated like the native
 * list; a person past the cap is told nothing false — their later repositories
 * are simply not offered, and that limit is reported upward (S14 notes).
 */
export async function listPushableRepositories(
  transport: ProxyTransport,
): Promise<Array<{ id: string; label: string }>> {
  const out: Array<{ id: string; label: string }> = [];
  for (let page = 1; page <= MAX_REPO_PAGES; page++) {
    const repos = await transport.send<Array<{ full_name?: unknown; permissions?: { push?: unknown } }>>({
      method: 'GET',
      url: vendorUrl(
        'github',
        `/user/repos?per_page=${REPO_PAGE_SIZE}&page=${page}&affiliation=owner,collaborator,organization_member`,
      ),
      headers: PROXY_HEADERS,
    });
    if (!Array.isArray(repos)) break;
    for (const repo of repos) {
      if (typeof repo.full_name === 'string' && repo.permissions?.push === true) {
        out.push({ id: repo.full_name, label: repo.full_name });
      }
    }
    if (repos.length < REPO_PAGE_SIZE) break;
  }
  return out;
}
