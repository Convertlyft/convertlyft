import { createSign } from 'node:crypto';
import type { PullRequestClient, RepoTarget, RepoTree } from './repo-pr.ts';
import { vendorUrl } from './vendor-endpoints.ts';

/**
 * CVL-93 seam 5 — the real `PullRequestClient`. `repo-pr.ts` only ever had
 * fakes for this interface; every other seam of this ticket (the guard, the
 * scanner) is provably safe without a live repo, but delivery needs a
 * concrete GitHub App client to be real at all.
 *
 * Built on `node:crypto` and `fetch` alone — no `@octokit/*` package exists
 * in this tree, and this loop's contract forbids `npm install` outright.
 * `crypto.createSign('RSA-SHA256')` signs the App JWT; every GitHub call
 * after that is a plain REST `fetch` carrying an installation token.
 *
 * Permissions this client exercises: Contents (read/write) and Pull
 * requests (write) only — Metadata:read is implicit in any authenticated
 * call. It never touches `.github/workflows/`; GitHub's own server-side
 * rule refuses an App-authored commit there regardless of what this code
 * asks for, which is a platform guarantee, not a check this file has to
 * make itself.
 */

export interface GitHubAppCredentials {
  appId: string;
  privateKeyPem: string;
  installationId: string;
}

function base64url(input: string | Buffer): string {
  return Buffer.from(input as never).toString('base64url');
}

/**
 * A GitHub App JWT: `iss` is the App id, `iat`/`exp` bracket now by no more
 * than 10 minutes (GitHub refuses a longer window), signed RS256 with the
 * App's own private key. `now` is UNIX seconds, injected so a test can pin
 * it rather than racing the clock.
 */
export function signAppJwt(appId: string, privateKeyPem: string, now: number): string {
  const header = { alg: 'RS256', typ: 'JWT' };
  // 60s back-dated: GitHub's own docs recommend this to tolerate clock drift
  // between this machine and GitHub's — an iat in GitHub's future is refused.
  const payload = { iat: now - 60, exp: now + 9 * 60, iss: appId };
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(privateKeyPem);
  return `${unsigned}.${base64url(signature)}`;
}

export interface InstallationToken {
  token: string;
  expiresAt: string;
}

/**
 * CVL-15 — a token exchange that failed, carrying the STATUS.
 *
 * The custody resolver has to tell "this installation was removed" (404/401,
 * which is the owner's own action and means reconnect) from "GitHub is having
 * a bad afternoon" (429/5xx, which is an outage and must never read as fifteen
 * customers needing to reconsent). A bare Error forced that decision to be
 * made by regex over a message, which is the shape `connect-vault` already
 * refuses for Pipedream.
 *
 * `body` is GitHub's error JSON, not a credential — the exchange failed, so no
 * token exists yet. It is carried for triage and is never logged by the
 * resolver, which prints the status only.
 */
export class GitHubTokenError extends Error {
  // Plain assignments, not constructor parameter properties: this file runs on
  // Node's native type stripping, which is erase-only and rejects them.
  readonly status: number;
  readonly body: string;
  constructor(status: number, body: string) {
    super(`installation token request failed: ${status}`);
    this.name = 'GitHubTokenError';
    this.status = status;
    this.body = body;
  }
}

/**
 * Exchanges the App JWT for a one-hour installation token — the token this
 * client's other calls actually authenticate with. `fetchImpl` and `now` are
 * both injected so this needs no live App and no network to test.
 */
/** C11 (SPEED-SCALE-BUILD): a GitHub call that has not answered in 10 s is given
 *  up (the caller's existing error path), instead of holding the request open. */
export const GITHUB_TIMEOUT_MS = 10_000;

export async function getInstallationToken(
  creds: GitHubAppCredentials,
  fetchImpl: typeof fetch = fetch,
  now: () => number = () => Math.floor(Date.now() / 1000),
): Promise<InstallationToken> {
  const jwt = signAppJwt(creds.appId, creds.privateKeyPem, now());
  const res = await fetchImpl(vendorUrl('github', `/app/installations/${creds.installationId}/access_tokens`), {
    method: 'POST',
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${jwt}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  if (!res.ok) {
    throw new GitHubTokenError(res.status, await res.text());
  }
  const body = (await res.json()) as { token: string; expires_at: string };
  return { token: body.token, expiresAt: body.expires_at };
}

/** Each path SEGMENT is encoded, never the whole path — the naive
 * `encodeURIComponent(path)` would also encode the `/` a repo path needs. */
function encodePath(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export interface GitHubAppClientOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * CVL-15 — the same client, built from a token somebody else already minted.
 *
 * `connect-native.mintInstallationToken` is the seam that mints, caches and
 * meters, and `vaultCredentials` is what a caller goes through to get one — so
 * a write path that handed this file the App private key would mint a SECOND
 * token in a SECOND cache and skip `touchConnectionOk` and the
 * `connection_usage` row entirely. One minter, one meter.
 *
 * `createGitHubAppClient` below is now this function plus a minter, so both
 * roads run exactly the same requests.
 */
export function createGitHubClientFromToken(
  token: string,
  opts: GitHubAppClientOptions = {},
): PullRequestClient {
  return buildClient(tokenRequest(async () => token, opts.fetchImpl ?? fetch));
}

export function createGitHubAppClient(creds: GitHubAppCredentials, opts: GitHubAppClientOptions = {}): PullRequestClient {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));

  let cached: { token: string; expiresAtSec: number } | null = null;

  async function token(): Promise<string> {
    const nowSec = now();
    // Refreshed a minute before expiry, same margin the JWT's own iat uses.
    if (cached && cached.expiresAtSec - 60 > nowSec) return cached.token;
    const { token: t, expiresAt } = await getInstallationToken(creds, fetchImpl, now);
    cached = { token: t, expiresAtSec: Math.floor(new Date(expiresAt).getTime() / 1000) };
    return cached.token;
  }

  return buildClient(tokenRequest(token, fetchImpl));
}

/**
 * S14 — one GitHub REST call: a path under api.github.com in, the Response out.
 *
 * THE TRANSPORT SEAM. Everything below `buildClient` — which requests are made,
 * what a 404 means, what an error says — is written against this and nothing
 * else, so the Pipedream lane (`github-custody.ts`) gets the same client by
 * handing in a different one of these, and the two custodies cannot drift.
 */
export type GithubRequest = (path: string, init?: RequestInit) => Promise<Response>;

/** The native transport: straight to GitHub under a token somebody minted. */
export function tokenRequest(token: () => Promise<string>, fetchImpl: typeof fetch): GithubRequest {
  return async (path, init = {}) => {
    const t = await token();
    return fetchImpl(vendorUrl('github', path), {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${t}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'content-type': 'application/json',
        ...(init.headers ?? {}),
      },
    });
  };
}

/** The `PullRequestClient` over ANY transport — see `GithubRequest`. */
export function createGitHubClient(request: GithubRequest): PullRequestClient {
  return buildClient(request);
}

function buildClient(gh: GithubRequest): PullRequestClient {
  return {
    async readFile(target: RepoTarget, path: string): Promise<string | null> {
      const res = await gh(`/repos/${target.owner}/${target.repo}/contents/${encodePath(path)}?ref=${target.base}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`readFile ${path} failed: ${res.status} ${await res.text()}`);
      const body = (await res.json()) as { content: string };
      return Buffer.from(body.content, 'base64').toString('utf8');
    },

    async branchExists(target: RepoTarget, branch: string): Promise<boolean> {
      const res = await gh(`/repos/${target.owner}/${target.repo}/git/ref/heads/${encodePath(branch)}`);
      if (res.status === 404) return false;
      if (!res.ok) throw new Error(`branchExists ${branch} failed: ${res.status} ${await res.text()}`);
      return true;
    },

    async createBranch(target: RepoTarget, branch: string): Promise<void> {
      const baseRef = await gh(`/repos/${target.owner}/${target.repo}/git/ref/heads/${encodePath(target.base)}`);
      if (!baseRef.ok) throw new Error(`base ref ${target.base} not found: ${baseRef.status} ${await baseRef.text()}`);
      const baseBody = (await baseRef.json()) as { object: { sha: string } };
      const res = await gh(`/repos/${target.owner}/${target.repo}/git/refs`, {
        method: 'POST',
        body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: baseBody.object.sha }),
      });
      if (!res.ok) throw new Error(`createBranch ${branch} failed: ${res.status} ${await res.text()}`);
    },

    async putFile(target: RepoTarget, branch: string, path: string, content: string, message: string): Promise<void> {
      const existing = await gh(`/repos/${target.owner}/${target.repo}/contents/${encodePath(path)}?ref=${branch}`);
      const sha = existing.ok ? ((await existing.json()) as { sha: string }).sha : undefined;
      const res = await gh(`/repos/${target.owner}/${target.repo}/contents/${encodePath(path)}`, {
        method: 'PUT',
        body: JSON.stringify({
          message,
          content: Buffer.from(content, 'utf8').toString('base64'),
          branch,
          ...(sha ? { sha } : {}),
        }),
      });
      if (!res.ok) throw new Error(`putFile ${path} failed: ${res.status} ${await res.text()}`);
    },

    async openDraftPr(target: RepoTarget, branch: string, title: string, body: string): Promise<{ url: string }> {
      const res = await gh(`/repos/${target.owner}/${target.repo}/pulls`, {
        method: 'POST',
        body: JSON.stringify({ title, head: branch, base: target.base, body, draft: true }),
      });
      if (!res.ok) throw new Error(`openDraftPr failed: ${res.status} ${await res.text()}`);
      const pr = (await res.json()) as { html_url: string };
      return { url: pr.html_url };
    },

    /**
     * CVL-15 — the pull request on `branch`, however it ended up.
     *
     * `state=all`, not `state=open`: `push()` calls this when the BRANCH
     * already exists, and a branch outlives the pull request on it. Answering
     * "none" for a merged one would report a change that already shipped as
     * never pushed, and the next call would try to open a second PR from a
     * branch that has nothing left to merge.
     *
     * The `head` filter is `owner:branch` — GitHub requires the owner prefix
     * and silently returns every open pull request without it, which would
     * hand back an unrelated URL rather than nothing.
     */
    /**
     * CVL-233 — the base branch's blob paths, in one request.
     *
     * `recursive=1` rather than a walk: a walk is one request per directory
     * against a customer's repository and a rate limit we share across every
     * tenant. `truncated` is carried through untouched; deciding what a
     * partial listing means is the scan's job, not the transport's.
     */
    async listFiles(target: RepoTarget): Promise<RepoTree | null> {
      const res = await gh(`/repos/${target.owner}/${target.repo}/git/trees/${encodePath(target.base)}?recursive=1`);
      // A refused question, not an empty repository. `openFixPr` throws on a
      // bad response because a failed write must be loud; a failed READ here
      // is handed back as null so the caller can say "we could not look"
      // rather than "we looked and found nothing".
      if (!res.ok) return null;
      const body = (await res.json()) as { tree?: Array<{ path?: string; type?: string }>; truncated?: boolean };
      return {
        paths: (body.tree ?? []).filter((e) => e.type === 'blob' && typeof e.path === 'string').map((e) => e.path as string),
        truncated: body.truncated === true,
      };
    },

    async findPr(target: RepoTarget, branch: string): Promise<{ url: string } | null> {
      const head = encodeURIComponent(`${target.owner}:${branch}`);
      const res = await gh(`/repos/${target.owner}/${target.repo}/pulls?state=all&head=${head}`);
      if (!res.ok) return null;
      const list = (await res.json()) as Array<{ html_url: string; state?: string }>;
      // Task 16 fix round 1: the state rides along, because `state=all` answers closed and merged
      // pull requests too and a caller linking one as "your draft" has to know which it got.
      const state = list[0]?.state === 'open' ? 'open' : list[0]?.state === 'closed' ? 'closed' : undefined;
      return list[0] ? { url: list[0].html_url, ...(state ? { state } : {}) } : null;
    },

    async readFileOnBranch(target: RepoTarget, branch: string, path: string): Promise<string | null> {
      const res = await gh(`/repos/${target.owner}/${target.repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`readFileOnBranch ${path} failed: ${res.status} ${await res.text()}`);
      const body = (await res.json()) as { content: string };
      return Buffer.from(body.content, 'base64').toString('utf8');
    },
  };
}
